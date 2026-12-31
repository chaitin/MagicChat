package httpserver

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// Every worker finishes before the owner can stop rooms or wait for writers.
// cancel belongs to the media group: success must keep its media context alive.
func rtcBotJoinAll(ctx context.Context, cancel context.CancelFunc, count, concurrency int, add func(int) error) error {
	if count < 0 || count > 99 || concurrency < 1 || concurrency > 8 {
		return fmt.Errorf("invalid robot join limits")
	}
	var next atomic.Int64
	var firstError error
	var failed sync.Once
	var workers sync.WaitGroup
	for worker := 0; worker < min(count, concurrency); worker++ {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for ctx.Err() == nil {
				index := int(next.Add(1))
				if index > count {
					return
				}
				if err := add(index); err != nil {
					failed.Do(func() { firstError = err; cancel() })
					return
				}
			}
		}()
	}
	workers.Wait()
	if firstError != nil {
		return firstError
	}
	return ctx.Err()
}

func TestRTCBotJoinAllBoundsWorkersAndKeepsMediaAlive(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	started, release, done := make(chan struct{}, 4), make(chan struct{}), make(chan error, 1)
	var mu sync.Mutex
	seen, active, peak := make(map[int]int), 0, 0
	go func() {
		done <- rtcBotJoinAll(ctx, cancel, 99, 4, func(index int) error {
			mu.Lock()
			active++
			peak = max(peak, active)
			seen[index]++
			mu.Unlock()
			if index <= 4 {
				started <- struct{}{}
			}
			select {
			case <-release:
			case <-ctx.Done():
			}
			mu.Lock()
			active--
			mu.Unlock()
			return ctx.Err()
		})
	}()
	for i := 0; i < 4; i++ {
		select {
		case <-started:
		case <-time.After(2 * time.Second):
			t.Fatal("joins did not run concurrently")
		}
	}
	close(release)
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("joins did not finish")
	}
	if ctx.Err() != nil || peak != 4 || active != 0 || len(seen) != 99 {
		t.Fatalf("media cancelled or workers/identities wrong: peak=%d active=%d count=%d", peak, active, len(seen))
	}
	for index := 1; index <= 99; index++ {
		if seen[index] != 1 {
			t.Fatalf("robot %d called %d times", index, seen[index])
		}
	}
}

func TestRTCBotJoinAllFailureCancelsAndWaitsForWorkers(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	started, fail, done := make(chan struct{}, 4), make(chan struct{}), make(chan error, 1)
	want := errors.New("admission failed")
	var active, calls atomic.Int64
	go func() {
		done <- rtcBotJoinAll(ctx, cancel, 99, 4, func(index int) error {
			active.Add(1)
			defer active.Add(-1)
			calls.Add(1)
			started <- struct{}{}
			if index == 1 {
				<-fail
				return want
			}
			<-ctx.Done()
			return ctx.Err()
		})
	}()
	for i := 0; i < 4; i++ {
		select {
		case <-started:
		case <-time.After(2 * time.Second):
			t.Fatal("workers did not start")
		}
	}
	close(fail)
	select {
	case err := <-done:
		if !errors.Is(err, want) || active.Load() != 0 || calls.Load() != 4 || ctx.Err() == nil {
			t.Fatalf("failure leaked work or lost its cause: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("failed joins did not cancel")
	}
}
