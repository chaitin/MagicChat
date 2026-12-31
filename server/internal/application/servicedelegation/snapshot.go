package servicedelegation

import (
	"crypto/rand"
	"encoding/hex"
	"log/slog"
	"slices"
	"strings"
	"time"

	"app/internal/store"
	"github.com/google/uuid"
	"gorm.io/gorm/clause"
)

// Bind runs inside the authorization-code transaction. A savepoint isolates
// optional writes; restoring the transaction and its settings is mandatory.
func (s *Service) Bind(g Grant) error {
	db := s.DB
	if err := db.SavePoint("service_delegation_bind").Error; err != nil {
		return err
	}
	restore := func(err error) error {
		if e := db.RollbackTo("service_delegation_bind").Error; e != nil {
			return e
		}
		if e := db.Exec("RELEASE SAVEPOINT service_delegation_bind").Error; e != nil {
			return e
		}
		slog.Warn("delegation snapshot unavailable", "source_client_id", g.ClientID, "grant_id", g.GrantID)
		return nil
	}
	var limits struct {
		LockTimeout      string
		StatementTimeout string
	}
	if db.Dialector.Name() == "postgres" {
		if err := db.Raw("SELECT current_setting('lock_timeout') AS lock_timeout, current_setting('statement_timeout') AS statement_timeout").Scan(&limits).Error; err != nil {
			return restore(err)
		}
		if err := db.Exec("SET LOCAL lock_timeout = '200ms'").Error; err != nil {
			return restore(err)
		}
		if err := db.Exec("SET LOCAL statement_timeout = '500ms'").Error; err != nil {
			return restore(err)
		}
	}
	row, cfg, err := ReadSettings(db, "SHARE")
	if err != nil {
		return restore(err)
	}
	if cfg.Config.Enabled {
		c, ok := clientByID(s.Identity.Clients(), g.ClientID)
		if ok && c.InstanceID == g.Instance && cfg.Instances[c.ID] == c.InstanceID && registeredSource(cfg, c.ID) {
			origin := store.ServiceDelegationOrigin{ID: uuid.NewString(), SourceInstance: g.Instance, GrantID: g.GrantID, SourceClientID: g.ClientID, Subject: g.Subject, ParentID: g.ParentID, SourceGeneration: g.Generation, CredentialGeneration: g.CredentialGeneration, ActivationGeneration: sourceActivation(cfg, c.ID), ExpiresAt: earliest(g.ExpiresAt, time.Now().Add(24*time.Hour))}
			result := db.Clauses(clause.OnConflict{DoNothing: true}).Create(&origin)
			if result.Error != nil {
				return restore(result.Error)
			}
			if result.RowsAffected == 1 {
				for _, r := range cfg.Config.Resources {
					if !r.Enabled || r.ClientID == c.ID {
						continue
					}
					target, ok := clientByID(s.Identity.Clients(), r.ClientID)
					if !ok || cfg.Instances[target.ID] != target.InstanceID || !validResourceScopes(target.EffectiveServiceType(), r.Scopes) {
						continue
					}
					b := make([]byte, 32)
					if _, err = rand.Read(b); err != nil {
						return restore(err)
					}
					identityContext := ""
					if slices.Contains(target.ServiceScopes, "directory.memberships.check") {
						identityContext = "groups.membership"
					}
					t := store.ServiceDelegationTarget{ID: uuid.NewString(), OriginID: origin.ID, TargetClientID: target.ID, TargetInstance: target.InstanceID, Audience: r.Audience, SID: hex.EncodeToString(b), Scopes: normalized(r.Scopes), IdentityContext: identityContext, ApprovalSource: "registered_clients", PolicyVersion: row.Version, ResourceGeneration: cfg.ResourceGenerations[target.ID], CredentialGeneration: target.CredentialGeneration}
					if err = db.Create(&t).Error; err != nil {
						return restore(err)
					}
				}
			}
		}
	}
	if db.Dialector.Name() == "postgres" {
		if err = db.Exec("SELECT set_config('lock_timeout', ?, true), set_config('statement_timeout', ?, true)", limits.LockTimeout, limits.StatementTimeout).Error; err != nil {
			return restore(err)
		}
	}
	return db.Exec("RELEASE SAVEPOINT service_delegation_bind").Error
}
func normalized(scopes []string) string {
	v := append([]string{}, scopes...)
	sortStrings(v)
	return strings.Join(v, " ")
}
