package servicedelegation

import (
	"context"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"app/internal/store"
	"github.com/google/uuid"
)

func TestReplayPostgresCancelledBeforeWriteRecovers(t *testing.T) {
	dsn := os.Getenv("POSTGRES_TEST_DSN")
	if dsn == "" {
		t.Skip("requires PostgreSQL")
	}
	base, err := store.OpenPostgres(dsn)
	if err != nil {
		t.Fatal(err)
	}
	pool, _ := base.DB()
	defer pool.Close()
	schema := "delegation_replay_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if err := base.Exec(`CREATE SCHEMA "` + schema + `"`).Error; err != nil {
		t.Fatal(err)
	}
	defer base.Exec(`DROP SCHEMA "` + schema + `" CASCADE`)
	u, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	q.Set("search_path", schema)
	u.RawQuery = q.Encode()
	db, err := store.OpenPostgres(u.String())
	if err != nil {
		t.Fatal(err)
	}
	pool, _ = db.DB()
	defer pool.Close()
	if err := db.AutoMigrate(&store.ServiceDelegationProofReplay{}); err != nil {
		t.Fatal(err)
	}
	identity, err := ReplayAuthority(db)
	if err != nil {
		t.Fatal(err)
	}
	const issuer = "https://identity.example"
	path := filepath.Join(t.TempDir(), "replay.ready")
	if err := os.WriteFile(path, []byte(issuer+"\n"+identity+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("MAGICCHAT_DELEGATION_REPLAY_READY_FILE", path)
	guard := &ReplayGuard{}
	p := proof{JKT: "test-key", JTI: uuid.NewString(), IssuedAt: time.Now()}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	err = guard.Consume(ctx, db, issuer, "token", p)
	var protocol *ProtocolError
	if !errors.As(err, &protocol) || protocol.Status != 503 {
		t.Fatalf("cancelled transaction setup should be temporary: %v", err)
	}
	if _, err := os.Stat(path + ".fault"); !os.IsNotExist(err) {
		t.Fatalf("cancellation before a write latched the verifier: %v", err)
	}
	if err := guard.Consume(context.Background(), db, issuer, "token", p); err != nil {
		t.Fatalf("unused proof did not succeed after recovery: %v", err)
	}
	if err := (&ReplayGuard{}).Consume(context.Background(), db, issuer, "token", p); err == nil {
		t.Fatal("committed proof replay accepted by a new verifier")
	}
}
