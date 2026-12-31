package oidcprovider

import (
	"context"
	"log/slog"
	"slices"
	"sync"
	"time"

	"app/internal/application/servicedelegation"
	"gorm.io/gorm"
)

const delegationJWKSConcurrency = 4
const delegationJWKSRetryInterval = 30 * time.Second

type delegationJWKSFetch func(context.Context, string) ([]string, error)

// Replan while requests are in flight. A healthy sender becoming due must not
// wait for an entire batch of unrelated timeout-prone endpoints to finish.
func (m *Manager) runDelegationJWKS(ctx context.Context) {
	m.runDelegationJWKSScheduler(ctx, servicedelegation.FetchJWKS, 5*time.Second)
}

func (m *Manager) runDelegationJWKSScheduler(ctx context.Context, fetch delegationJWKSFetch, interval time.Duration) {
	m.runDelegationJWKSWithRetry(ctx, fetch, interval, delegationJWKSRetryInterval)
}

func orderDelegationJWKSJobs(jobs []servicedelegation.JWKSJob, lastAttempt map[string]time.Time, now time.Time) {
	slices.SortStableFunc(jobs, func(a, b servicedelegation.JWKSJob) int {
		deadlineA, deadlineB := a.SnapshotValidUntil(), b.SnapshotValidUntil()
		liveA, liveB := deadlineA.After(now), deadlineB.After(now)
		if liveA != liveB {
			if liveA {
				return -1
			}
			return 1
		}
		if liveA {
			return deadlineA.Compare(deadlineB)
		}
		// Never-attempted senders sort before retries. Preserve attempt history
		// past cooldown expiry, otherwise a large failing prefix can monopolize us.
		return lastAttempt[a.ClientID].Compare(lastAttempt[b.ClientID])
	})
}

func (m *Manager) runDelegationJWKSWithRetry(ctx context.Context, fetch delegationJWKSFetch, interval, retryInterval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	completed := make(chan string, delegationJWKSConcurrency)
	inFlight := map[string]bool{}
	lastAttempt := map[string]time.Time{}
	var pending sync.WaitGroup
	defer pending.Wait()
	dispatch := func() {
		if ctx.Err() != nil {
			return
		}
		jobs, err := m.planDelegationJWKS(ctx)
		if err != nil {
			slog.WarnContext(ctx, "delegation JWKS planning unavailable")
			return
		}
		now := time.Now()
		orderDelegationJWKSJobs(jobs, lastAttempt, now)
		// Bound history across registration churn, without forgetting any queued
		// sender's place just because its retry cooldown has elapsed.
		if len(lastAttempt) > 200 {
			queued := map[string]bool{}
			for _, job := range jobs {
				queued[job.ClientID] = true
			}
			for id := range lastAttempt {
				if !queued[id] && !inFlight[id] {
					delete(lastAttempt, id)
				}
			}
		}
		for _, job := range jobs {
			if len(inFlight) >= delegationJWKSConcurrency {
				break
			}
			if inFlight[job.ClientID] || now.Before(lastAttempt[job.ClientID].Add(retryInterval)) {
				continue
			}
			inFlight[job.ClientID] = true
			lastAttempt[job.ClientID] = now
			pending.Add(1)
			go func(job servicedelegation.JWKSJob) {
				defer pending.Done()
				m.refreshDelegationJWKS(ctx, job, fetch)
				completed <- job.ClientID
			}(job)
		}
	}
	dispatch()
	for {
		select {
		case <-ctx.Done():
			return
		case id := <-completed:
			delete(inFlight, id)
			dispatch()
		case <-ticker.C:
			dispatch()
		}
	}
}

func (m *Manager) planDelegationJWKS(ctx context.Context) ([]servicedelegation.JWKSJob, error) {
	var jobs []servicedelegation.JWKSJob
	err := m.configDB(ctx).Transaction(func(tx *gorm.DB) error {
		row, err := m.read(tx, "SHARE")
		if err != nil || !row.Enabled {
			return err
		}
		cfg, err := m.decode(row)
		if err != nil {
			return err
		}
		jobs, err = servicedelegation.PlanJWKSSync(tx, cfg.Clients)
		return err
	})
	return jobs, err
}

// One bounded pass is also used by integration tests and explicit refreshes.
func (m *Manager) syncDelegationJWKS(ctx context.Context, fetch delegationJWKSFetch) {
	jobs, err := m.planDelegationJWKS(ctx)
	if err != nil {
		slog.WarnContext(ctx, "delegation JWKS planning unavailable")
		return
	}
	var pending sync.WaitGroup
	limit := make(chan struct{}, delegationJWKSConcurrency)
	for _, job := range jobs {
		select {
		case <-ctx.Done():
			pending.Wait()
			return
		case limit <- struct{}{}:
		}
		pending.Add(1)
		go func(job servicedelegation.JWKSJob) {
			defer pending.Done()
			defer func() { <-limit }()
			m.refreshDelegationJWKS(ctx, job, fetch)
		}(job)
	}
	pending.Wait()
}

func (m *Manager) refreshDelegationJWKS(ctx context.Context, job servicedelegation.JWKSJob, fetch delegationJWKSFetch) {
	attempt, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	fetchedAt := time.Now().UTC()
	keys, err := fetch(attempt, job.URL)
	if err == nil {
		err = m.configDB(attempt).Transaction(func(tx *gorm.DB) error {
			if err := delegationBudgets(tx); err != nil {
				return err
			}
			row, err := m.read(tx, "SHARE")
			if err != nil || !row.Enabled {
				return err
			}
			cfg, err := m.decode(row)
			if err != nil {
				return err
			}
			return servicedelegation.ApplyJWKS(tx, cfg.Clients, job, keys, fetchedAt)
		})
	}
	if err != nil && ctx.Err() == nil {
		slog.WarnContext(ctx, "delegation JWKS refresh unavailable", "client_id", job.ClientID)
	}
}
