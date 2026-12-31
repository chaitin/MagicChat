package oidcprovider

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"app/internal/application/servicedelegation"
	"app/internal/config"
	"app/internal/store"
)

func TestDelegationJWKSRefreshDoesNotExtendFailedSnapshot(t *testing.T) {
	d := delegationSetup(t)
	ctx := context.Background()
	row, cfg, err := servicedelegation.ReadSettings(d.db, "")
	if err != nil {
		t.Fatal(err)
	}
	snapshot := cfg.JWKSSnapshots["magicdoc"]
	snapshot.SyncedAt = time.Now().UTC().Add(-time.Minute)
	cfg.JWKSSnapshots["magicdoc"] = snapshot
	data, _ := json.Marshal(cfg)
	if err := d.db.Model(&row).Update("payload", string(data)).Error; err != nil {
		t.Fatal(err)
	}
	d.m.syncDelegationJWKS(ctx, func(context.Context, string) ([]string, error) { return nil, errors.New("unavailable") })
	_, after, err := servicedelegation.ReadSettings(d.db, "")
	if err != nil || after.JWKSSnapshots["magicdoc"] != snapshot {
		t.Fatal("failed network request changed trusted snapshot")
	}
	// Network I/O must not hold the authorization/configuration connection:
	// setup caps this pool at one, so saving here would otherwise deadlock.
	other := base64.RawURLEncoding.EncodeToString([]byte(strings.Repeat("x", 32)))
	d.m.syncDelegationJWKS(ctx, func(_ context.Context, raw string) ([]string, error) {
		if raw != "https://docs.example"+servicedelegation.SenderJWKSPath {
			t.Error("endpoint was not derived from callback")
		}
		d.cfg.Resources[0].Enabled = false
		_, err := d.m.SaveDelegation(ctx, d.state.Version, d.state.DelegationVersion, d.cfg, nil)
		return []string{other}, err
	})
	var n int64
	if err := d.db.Model(&store.ServiceDelegationSenderKey{}).Where("jkt = ?", other).Count(&n).Error; err != nil || n != 0 {
		t.Fatal("fetch from prior config created a key")
	}
}

func TestDelegationSenderCallbackCannotStartSharingJWKS(t *testing.T) {
	d := delegationSetup(t)
	ctx := context.Background()
	var source config.OIDCClient
	for _, client := range d.state.Clients {
		if client.ID == "magicdoc" {
			source = client
		}
	}
	other := config.OIDCClient{ID: "second-source", RedirectURIs: []string{"https://second.example/callback"}, Scopes: []string{"openid"}}
	state, err := d.m.SaveClient(ctx, d.state.Version, other, true)
	if err != nil {
		t.Fatal(err)
	}
	d.cfg.Senders = append(d.cfg.Senders, servicedelegation.Sender{ClientID: other.ID})
	state, err = d.m.SaveDelegation(ctx, state.Version, state.DelegationVersion, d.cfg, nil)
	if err != nil {
		t.Fatal(err)
	}
	source.RedirectURIs = []string{"https://second.example/another-path"}
	if _, err := d.m.SaveClient(ctx, state.Version, source, false); err == nil {
		t.Fatal("client edit created a shared sender JWKS endpoint")
	}
	after, err := d.m.Get(ctx)
	if err != nil || after.Version != state.Version {
		t.Fatal("rejected callback edit changed the version")
	}
	for _, client := range after.Clients {
		if client.ID == source.ID && client.RedirectURIs[0] != "https://docs.example/callback" {
			t.Fatal("rejected callback was persisted")
		}
	}
}

func TestDelegationJWKSSchedulerRefreshesDueSenderBeforeFinishingSlowBatch(t *testing.T) {
	d := delegationSetup(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var row store.OIDCSettings
	if err := d.db.First(&row, "id = 1").Error; err != nil {
		t.Fatal(err)
	}
	var cfg config.OIDCConfig
	if err := json.Unmarshal([]byte(row.Payload), &cfg); err != nil {
		t.Fatal(err)
	}
	source := cfg.Clients[0]
	var senders []servicedelegation.Sender
	for i := 0; i < 99; i++ {
		client := source
		client.ID = fmt.Sprintf("blocked-%02d", i)
		client.InstanceID, client.CredentialGeneration = client.ID+"-instance", client.ID+"-credential"
		client.RedirectURIs = []string{"https://" + client.ID + ".test/callback"}
		cfg.Clients = append(cfg.Clients, client)
		senders = append(senders, servicedelegation.Sender{ClientID: client.ID})
	}
	senders = append(senders, servicedelegation.Sender{ClientID: "magicdoc"})
	data, _ := json.Marshal(cfg)
	if err := d.db.Model(&row).Update("payload", string(data)).Error; err != nil {
		t.Fatal(err)
	}
	d.cfg.Senders = senders
	if _, err := d.m.SaveDelegation(ctx, d.state.Version, d.state.DelegationVersion, d.cfg, nil); err != nil {
		t.Fatal(err)
	}
	started := make(chan struct{}, 100)
	releaseOne := make(chan struct{}, 1)
	healthy := make(chan int32, 1)
	var blocked atomic.Int32
	done := make(chan struct{})
	go func() {
		defer close(done)
		d.m.runDelegationJWKSScheduler(ctx, func(attempt context.Context, endpoint string) ([]string, error) {
			if endpoint == "https://docs.example"+servicedelegation.SenderJWKSPath {
				healthy <- blocked.Load()
				return []string{d.jkt}, nil
			}
			blocked.Add(1)
			started <- struct{}{}
			select {
			case <-releaseOne:
				return nil, errors.New("unavailable")
			case <-attempt.Done():
				return nil, attempt.Err()
			}
		}, 5*time.Millisecond)
	}()
	t.Cleanup(func() {
		cancel()
		select {
		case <-done:
		case <-time.After(3 * time.Second):
			t.Error("scheduler did not shut down")
		}
	})
	for i := 0; i < 4; i++ {
		select {
		case <-started:
		case <-time.After(2 * time.Second):
			t.Fatal("initial workers did not start")
		}
	}
	// The healthy sender was too fresh for the initial pass, then became due
	// while all four slots were occupied. A batch-only scheduler loses it here.
	snapshotRow, state, err := servicedelegation.ReadSettings(d.db, "")
	if err != nil {
		t.Fatal(err)
	}
	snapshot := state.JWKSSnapshots["magicdoc"]
	snapshot.SyncedAt = time.Now().Add(-30 * time.Second)
	state.JWKSSnapshots["magicdoc"] = snapshot
	data, _ = json.Marshal(state)
	if err := d.db.Model(&snapshotRow).Update("payload", string(data)).Error; err != nil {
		t.Fatal(err)
	}
	releaseOne <- struct{}{}
	select {
	case count := <-healthy:
		if count != 4 {
			t.Fatalf("healthy sender waited behind additional failed endpoints: %d", count)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("healthy sender waited for the entire slow batch")
	}
}

func TestDelegationJWKSSchedulerTriesAllSendersBeforeRetryingFailures(t *testing.T) {
	d := delegationSetup(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var row store.OIDCSettings
	if err := d.db.First(&row, "id = 1").Error; err != nil {
		t.Fatal(err)
	}
	var cfg config.OIDCConfig
	if err := json.Unmarshal([]byte(row.Payload), &cfg); err != nil {
		t.Fatal(err)
	}
	var senders []servicedelegation.Sender
	for i := 0; i < 99; i++ {
		client := cfg.Clients[0]
		client.ID = fmt.Sprintf("slow-%02d", i)
		client.InstanceID, client.CredentialGeneration = client.ID+"-instance", client.ID+"-credential"
		client.RedirectURIs = []string{"https://" + client.ID + ".test/callback"}
		cfg.Clients = append(cfg.Clients, client)
		senders = append(senders, servicedelegation.Sender{ClientID: client.ID})
	}
	senders = append(senders, servicedelegation.Sender{ClientID: "magicdoc"})
	data, _ := json.Marshal(cfg)
	if err := d.db.Model(&row).Update("payload", string(data)).Error; err != nil {
		t.Fatal(err)
	}
	d.cfg.Senders = senders
	if _, err := d.m.SaveDelegation(ctx, d.state.Version, d.state.DelegationVersion, d.cfg, nil); err != nil {
		t.Fatal(err)
	}
	settingsRow, settings, err := servicedelegation.ReadSettings(d.db, "")
	if err != nil {
		t.Fatal(err)
	}
	settings.JWKSSnapshots = nil
	data, _ = json.Marshal(settings)
	if err := d.db.Model(&settingsRow).Update("payload", string(data)).Error; err != nil {
		t.Fatal(err)
	}
	var attempts atomic.Int32
	healthy := make(chan int32, 1)
	done := make(chan struct{})
	go func() {
		defer close(done)
		d.m.runDelegationJWKSWithRetry(ctx, func(attempt context.Context, endpoint string) ([]string, error) {
			if endpoint == "https://docs.example"+servicedelegation.SenderJWKSPath {
				select {
				case healthy <- attempts.Load():
				default:
				}
				return []string{d.jkt}, nil
			}
			attempts.Add(1)
			timer := time.NewTimer(3 * time.Millisecond)
			defer timer.Stop()
			select {
			case <-timer.C:
				return nil, errors.New("timeout")
			case <-attempt.Done():
				return nil, attempt.Err()
			}
		}, time.Millisecond, time.Millisecond)
	}()
	t.Cleanup(func() {
		cancel()
		select {
		case <-done:
		case <-time.After(3 * time.Second):
			t.Error("scheduler did not stop")
		}
	})
	select {
	case count := <-healthy:
		// The final four goroutines may start in any order, so up to three
		// already-dispatched failures can begin after the healthy sender.
		if count < 96 || count > 99 {
			t.Fatalf("retried failing endpoints before untried healthy sender: %d attempts", count)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("untried healthy sender starved behind retries")
	}
}

func TestDelegationJWKSRetryOrderRemembersExpiredCooldowns(t *testing.T) {
	now := time.Now()
	jobs := []servicedelegation.JWKSJob{{ClientID: "recent"}, {ClientID: "oldest"}, {ClientID: "untried"}}
	last := map[string]time.Time{"recent": now.Add(-time.Minute), "oldest": now.Add(-2 * time.Minute)}
	orderDelegationJWKSJobs(jobs, last, now)
	for i, want := range []string{"untried", "oldest", "recent"} {
		if jobs[i].ClientID != want {
			t.Fatalf("unexpected order: %v", jobs)
		}
	}
}
