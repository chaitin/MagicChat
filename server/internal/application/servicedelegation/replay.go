package servicedelegation

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"app/internal/store"
	"golang.org/x/time/rate"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// ReplayGuard requires an operator-owned file outside the authorization database.
// Its contents pin the PostgreSQL system identifier, address and postmaster start.
// Any uncertain write or authority change latches the verifier until manual recovery.
type ReplayGuard struct {
	mu      sync.Mutex
	failed  bool
	entry   *rate.Limiter
	clients map[string]rateEntry
	grants  map[string]rateEntry
}

var errReplayAuthorityChanged = errors.New("replay database authority changed")

func ReplayAuthority(db *gorm.DB) (string, error) {
	var row struct {
		Identity string
		Recovery bool
	}
	err := db.Raw(`SELECT (pg_control_system()).system_identifier::text || '/' || COALESCE(inet_server_addr()::text,'local') || '/' || COALESCE(inet_server_port()::text,'local') || '/' || EXTRACT(EPOCH FROM pg_postmaster_start_time())::text || '/' || current_database() || '/' || current_schema() || '/' || to_regclass('service_delegation_proof_replays')::oid::text AS identity, pg_is_in_recovery() AS recovery`).Scan(&row).Error
	if err != nil {
		return "", err
	}
	if row.Recovery || row.Identity == "" {
		return "", errReplayAuthorityChanged
	}
	return row.Identity, nil
}
func (g *ReplayGuard) trip(path string) {
	g.failed = true
	f, e := os.OpenFile(path+".fault", os.O_CREATE|os.O_WRONLY, 0600)
	if e == nil {
		_, e = f.WriteString(time.Now().UTC().Format(time.RFC3339) + " manual replay recovery required\n")
		if e == nil {
			e = f.Sync()
		}
		if closeErr := f.Close(); e == nil {
			e = closeErr
		}
	}
	if e != nil {
		_ = os.Remove(path)
	}
	// Persist directory entries as well as the fault file itself.
	if dir, err := os.Open(filepath.Dir(path)); err == nil {
		_ = dir.Sync()
		_ = dir.Close()
	}

}
func (g *ReplayGuard) Consume(ctx context.Context, db *gorm.DB, issuer, purpose string, p proof) error {
	g.mu.Lock()
	failed := g.failed
	g.mu.Unlock()
	path := os.Getenv("MAGICCHAT_DELEGATION_REPLAY_READY_FILE")
	if path == "" || failed || db.Dialector.Name() != "postgres" {
		return &ProtocolError{"temporarily_unavailable", 503}
	}
	if _, e := os.Stat(path + ".fault"); e == nil || !os.IsNotExist(e) {
		return &ProtocolError{"temporarily_unavailable", 503}
	}
	approved, e := os.ReadFile(path)
	if e != nil {
		return &ProtocolError{"temporarily_unavailable", 503}
	}
	// The short transaction has no enclosing provider/authorization connection.
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	var inserted, writeAttempted bool
	e = db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SET LOCAL lock_timeout = '500ms'").Error; err != nil {
			return err
		}
		if err := tx.Exec("SET LOCAL statement_timeout = '1500ms'").Error; err != nil {
			return err
		}
		identity, err := ReplayAuthority(tx)
		if err != nil {
			return err
		}
		if strings.TrimSpace(string(approved)) != issuer+"\n"+identity {
			return errReplayAuthorityChanged
		}
		now := time.Now().UTC()
		row := store.ServiceDelegationProofReplay{Purpose: issuer + "/" + purpose, JKT: p.JKT, JTI: p.JTI, CreatedAt: now, ExpiresAt: now.Add(90 * time.Second)}
		if err := ctx.Err(); err != nil {
			return err
		}
		writeAttempted = true
		result := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&row)
		inserted = result.RowsAffected == 1
		return result.Error
	})
	if e != nil {
		// Setup and authority reads cannot consume a proof. Only uncertain
		// writes or a confirmed authority change require operator recovery.
		if writeAttempted || errors.Is(e, errReplayAuthorityChanged) {
			g.mu.Lock()
			g.trip(path)
			g.mu.Unlock()
			return &ProtocolError{"server_error", 500}
		}
		return &ProtocolError{"temporarily_unavailable", 503}
	}
	g.mu.Lock()
	failed = g.failed
	g.mu.Unlock()
	if failed {
		return &ProtocolError{"temporarily_unavailable", 503}
	}
	if _, err := os.Stat(path + ".fault"); err == nil || !os.IsNotExist(err) {
		return &ProtocolError{"temporarily_unavailable", 503}
	}
	if _, err := os.Stat(path); err != nil {
		return &ProtocolError{"temporarily_unavailable", 503}
	}
	if !inserted {
		return reject("invalid_dpop_proof")
	}
	return nil
}

// CheckReady uses the caller's existing primary transaction, never another pool
// connection. It prevents final issuance and renewal against a replaced store.
func (g *ReplayGuard) CheckReady(db *gorm.DB, issuer string) error {
	g.mu.Lock()
	failed := g.failed
	g.mu.Unlock()
	path := os.Getenv("MAGICCHAT_DELEGATION_REPLAY_READY_FILE")
	if path == "" || failed || db.Dialector.Name() != "postgres" {
		return &ProtocolError{"temporarily_unavailable", 503}
	}
	if _, e := os.Stat(path + ".fault"); e == nil || !os.IsNotExist(e) {
		return &ProtocolError{"temporarily_unavailable", 503}
	}
	pin, e := os.ReadFile(path)
	if e != nil {
		return &ProtocolError{"temporarily_unavailable", 503}
	}
	identity, e := ReplayAuthority(db)
	if e != nil && !errors.Is(e, errReplayAuthorityChanged) {
		// A cancelled read does not establish a change to replay authority.
		return &ProtocolError{"temporarily_unavailable", 503}
	}
	if e != nil || strings.TrimSpace(string(pin)) != issuer+"\n"+identity {
		g.mu.Lock()
		g.trip(path)
		g.mu.Unlock()
		return &ProtocolError{"server_error", 500}
	}
	return nil
}
