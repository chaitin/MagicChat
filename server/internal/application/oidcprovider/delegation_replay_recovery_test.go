package oidcprovider

import (
	"context"
	"errors"
	"os"
	"testing"

	"app/internal/application/servicedelegation"
)

func TestDelegationPostgresReplayReadCancellationDoesNotLatch(t *testing.T) {
	if os.Getenv("POSTGRES_TEST_DSN") == "" {
		t.Skip("requires PostgreSQL")
	}
	d := delegationSetup(t)
	d.ready(t)
	guard := &servicedelegation.ReplayGuard{}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	err := guard.CheckReady(d.db.WithContext(ctx), d.s.Config.Issuer)
	var protocol *servicedelegation.ProtocolError
	if !errors.As(err, &protocol) || protocol.Status != 503 {
		t.Fatalf("cancelled authority read should be temporarily unavailable: %v", err)
	}
	path := os.Getenv("MAGICCHAT_DELEGATION_REPLAY_READY_FILE")
	if _, err := os.Stat(path + ".fault"); !os.IsNotExist(err) {
		t.Fatalf("read-only cancellation created a persistent fault: %v", err)
	}
	if err := guard.CheckReady(d.db, d.s.Config.Issuer); err != nil {
		t.Fatalf("authority check did not recover: %v", err)
	}
	// An actual authority mismatch must still latch across requests and guards.
	if err := os.WriteFile(path, []byte("different authority\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := guard.CheckReady(d.db, d.s.Config.Issuer); err == nil {
		t.Fatal("changed authority accepted")
	}
	if _, err := os.Stat(path + ".fault"); err != nil {
		t.Fatalf("authority mismatch did not persist its fault: %v", err)
	}
	if err := (&servicedelegation.ReplayGuard{}).CheckReady(d.db, d.s.Config.Issuer); err == nil {
		t.Fatal("new verifier ignored persistent authority fault")
	}
}
