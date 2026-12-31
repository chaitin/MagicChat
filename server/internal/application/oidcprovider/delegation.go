package oidcprovider

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"app/internal/application/servicedelegation"
	"app/internal/config"
	"app/internal/store"
	"github.com/ory/fosite"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type delegationIdentity struct{ s *Service }

func (a delegationIdentity) Clients() []config.OIDCClient { return a.s.Config.Clients }
func (a delegationIdentity) AuthenticateClient(ctx context.Context, r *http.Request) (config.OIDCClient, error) {
	if !validClientAuthentication(r) {
		return config.OIDCClient{}, &servicedelegation.ProtocolError{Code: "invalid_client", Status: 401}
	}
	// Fosite owns Basic decoding, configured bcrypt and authentication policy.
	client, err := a.s.OAuth.(*fosite.Fosite).AuthenticateClient(ctx, r, r.PostForm)
	if err != nil {
		return config.OIDCClient{}, &servicedelegation.ProtocolError{Code: "invalid_client", Status: 401}
	}
	c, ok := a.s.Storage.Registration(client.GetID())
	if !ok {
		return c, &servicedelegation.ProtocolError{Code: "invalid_client", Status: 401}
	}
	return c, nil
}
func (a delegationIdentity) AuthenticateSource(ctx context.Context, token, client string) (servicedelegation.Grant, error) {
	req, err := a.s.Authenticate(ctx, token, "", true)
	if err != nil {
		var storageErr *providerStorageError
		if errors.As(err, &storageErr) {
			return servicedelegation.Grant{}, err
		}
		return servicedelegation.Grant{}, &servicedelegation.ProtocolError{Code: "invalid_grant", Status: 400}
	}
	if req.GetClient().GetID() != client {
		return servicedelegation.Grant{}, &servicedelegation.ProtocolError{Code: "invalid_grant", Status: 400}
	}
	sess := req.GetSession().(*Session)
	c, _ := a.s.Storage.Registration(client)
	return servicedelegation.Grant{ClientID: client, Instance: c.InstanceID, CredentialGeneration: c.CredentialGeneration, GrantID: req.GetID(), Subject: sess.Subject, ParentID: sess.ParentID, Generation: sess.Generation, ExpiresAt: sess.GetExpiresAt(fosite.AccessToken)}, nil
}
func (a delegationIdentity) CheckSourceGrant(ctx context.Context, grants []servicedelegation.Grant) (map[string]time.Time, error) {
	return a.s.CheckSourceGrant(ctx, grants)
}

// CheckSourceGrant reads only active access/refresh authority, not cleanup dates
// or consumed refresh tombstones. Callers supply a single primary DB snapshot.
func (s *Service) CheckSourceGrant(ctx context.Context, grants []servicedelegation.Grant) (map[string]time.Time, error) {
	result := map[string]time.Time{}
	if len(grants) == 0 {
		return result, nil
	}
	pairs := [][]string{}
	parents := []string{}
	byGrant := map[string]servicedelegation.Grant{}
	for _, g := range grants {
		c, ok := s.Storage.Registration(g.ClientID)
		if !ok || c.InstanceID != g.Instance || c.CredentialGeneration != g.CredentialGeneration || c.Generation != g.Generation || !validUUID(g.Subject) || !validUUID(g.ParentID) {
			continue
		}
		pairs = append(pairs, []string{g.ClientID, g.GrantID})
		parents = append(parents, g.ParentID)
		byGrant[g.ClientID+"\x00"+g.GrantID] = g
	}
	if len(pairs) == 0 {
		return result, nil
	}
	db := s.Storage.db(ctx)
	var records []store.OIDCRecord
	if err := db.Where("(client_id, request_id) IN ? AND kind IN ? AND active = ?", pairs, []string{"access", "refresh"}, true).Find(&records).Error; err != nil {
		return nil, err
	}
	var roots []store.UserSession
	if err := db.Model(&store.UserSession{}).Select("user_sessions.*").Joins("JOIN users ON users.id = user_sessions.user_id AND users.status = ?", store.UserStatusActive).Where("user_sessions.id IN ? AND parent_session_id IS NULL", parents).Find(&roots).Error; err != nil {
		return nil, err
	}
	byParent := map[string]store.UserSession{}
	for _, p := range roots {
		byParent[p.ID] = p
	}
	now := time.Now().UTC()
	for _, row := range records {
		g, ok := byGrant[row.ClientID+"\x00"+row.RequestID]
		if !ok || row.Subject != g.Subject || row.ParentID != g.ParentID {
			continue
		}
		root, ok := byParent[g.ParentID]
		if !ok || root.UserID != g.Subject {
			continue
		}
		parentExpiry := root.ExpiresAt
		if root.RefreshTokenHash != nil {
			if root.RefreshExpiresAt == nil || root.RefreshAbsoluteExpiresAt == nil {
				continue
			}
			parentExpiry = minTime(*root.RefreshExpiresAt, *root.RefreshAbsoluteExpiresAt)
		}
		req := &fosite.Request{Client: &fosite.DefaultClient{}, Session: newSession()}
		if err := json.Unmarshal([]byte(row.Payload), req); err != nil {
			return nil, err
		}
		sess := req.Session.(*Session)
		if req.ID != g.GrantID || sess.Subject != g.Subject || sess.ParentID != g.ParentID || sess.Generation != g.Generation {
			continue
		}
		typ := fosite.AccessToken
		if row.Kind == "refresh" {
			typ = fosite.RefreshToken
		}
		expiry := minTime(sess.GetExpiresAt(typ), minTime(parentExpiry, g.ExpiresAt))
		if expiry.After(now) {
			key := g.Instance + "\x00" + g.GrantID
			if expiry.After(result[key]) {
				result[key] = expiry.UTC()
			}
		}
	}
	return result, nil
}
func (s *Service) delegation(ctx context.Context) *servicedelegation.Service {
	return &servicedelegation.Service{DB: s.Storage.db(ctx), Replay: s.delegationReplay, Identity: delegationIdentity{s}, Issuer: s.Config.Issuer}
}
func (m *Manager) DispatchDelegation(w http.ResponseWriter, r *http.Request) bool {
	return servicedelegation.Dispatch(w, r, m.issuer, m.configDB(r.Context()), func(ctx context.Context, client string, final bool, operation func(*servicedelegation.Service, context.Context) error) error {
		ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		return m.configDB(ctx).Transaction(func(db *gorm.DB) error {
			if db.Dialector.Name() == "postgres" {
				if err := db.Exec("SET LOCAL lock_timeout = '500ms'").Error; err != nil {
					return err
				}
				if err := db.Exec("SET LOCAL statement_timeout = '2s'").Error; err != nil {
					return err
				}
			}
			row, err := m.read(db, "SHARE")
			if err != nil {
				return err
			}
			if !row.Enabled {
				return &servicedelegation.ProtocolError{Code: "temporarily_unavailable", Status: 503}
			}
			s, err := m.provider(row)
			if err != nil {
				return err
			}
			ctx = context.WithValue(ctx, transactionKey{}, db)
			if final {
				if err := db.Clauses(clause.OnConflict{DoNothing: true}).Create(&store.OIDCClientLock{ID: client}).Error; err != nil {
					return err
				}
				var lock store.OIDCClientLock
				if err := db.Clauses(clause.Locking{Strength: "UPDATE"}).First(&lock, "id = ?", client).Error; err != nil {
					return err
				}
			}
			return operation(s.delegation(ctx), ctx)
		})
	}, &m.delegationReplay)
}
func (m *Manager) SaveDelegation(ctx context.Context, version, delegationVersion int64, input servicedelegation.Config, reapprove []string, confirmAccessModel ...bool) (ManagementState, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	var result ManagementState
	err := m.configDB(ctx).Transaction(func(tx *gorm.DB) error {
		if e := delegationBudgets(tx); e != nil {
			return e
		}
		row, err := m.read(tx, "SHARE")
		if err != nil {
			return err
		}
		if row.Version != version {
			return ErrConflict
		}
		cfg, err := m.decode(row)
		if err != nil {
			return err
		}
		err = servicedelegation.SaveSettings(tx, cfg.Clients, delegationVersion, input, reapprove, confirmAccessModel...)
		if errors.Is(err, servicedelegation.ErrConflict) {
			return ErrConflict
		}
		var v *servicedelegation.ValidationError
		if errors.As(err, &v) {
			return invalid(v.Message)
		}
		if err != nil {
			return err
		}
		result, err = m.state(row)
		if err != nil {
			return err
		}
		result.Delegation, result.DelegationVersion, err = servicedelegation.View(tx, cfg.Clients)
		return err
	})
	// Another OIDC edit may hold the shared configuration row beyond this
	// operation's lock budget. Its transaction has rolled back; let the
	// administrator refresh the optimistic versions instead of returning 500.
	var lockError interface{ SQLState() string }
	if errors.As(err, &lockError) && lockError.SQLState() == "55P03" {
		err = ErrConflict
	}
	if err == nil {
		slog.InfoContext(ctx, "delegation configuration saved", "delegation_version", result.DelegationVersion, "reapprove_clients", reapprove)
	}
	return result, err
}

type checkStartKey struct{}

func checkStarted(ctx context.Context) time.Time {
	if t, ok := ctx.Value(checkStartKey{}).(time.Time); ok {
		return t
	}
	return time.Now().UTC()
}
func (m *Manager) WithCheckProvider(ctx context.Context, operation func(*Service, context.Context) error) error {
	ctx = context.WithValue(ctx, checkStartKey{}, time.Now().UTC())
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	return m.configDB(ctx).Transaction(func(tx *gorm.DB) error {
		if e := delegationBudgets(tx); e != nil {
			return e
		}
		row, err := m.read(tx, "")
		if err != nil {
			return err
		}
		if !row.Enabled {
			return ErrDisabled
		}
		provider, err := m.provider(row)
		if err != nil {
			return err
		}
		return operation(provider, context.WithValue(ctx, transactionKey{}, tx))
	}, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
}

func delegationDiscovery(issuer string) map[string]any {
	return map[string]any{
		"version": 1, "approval_mode": "registered_clients", "target_audience_suffix": servicedelegation.AudienceSuffix, "dpop_key_registration_required": false, "dpop_key_source": "callback_origin_jwks", "sender_jwks_path": servicedelegation.SenderJWKSPath, "sender_jwks_refresh_seconds": 30, "sender_jwks_max_age_seconds": 120, "token_endpoint_nonce_required": true, "revocation_endpoint_nonce_required": true, "jwks_uri": issuer + "/oidc/jwks?purpose=delegation", "sessions_check_token_id_supported": true, "memberships_check_token_id_supported": true, "max_check_batch_size": 100, "max_lease_seconds": 5, "revocation_guarantee": "new_operation_admission", "resource_request_profile": "bounded_http", "long_lived_connections_supported": false, "target_revocation_parameter": "delegation_audience", "target_revocation_response_field": "revocation_scope",
	}
}

func (m *Manager) RotateDelegationSigningKey(ctx context.Context, version, delegationVersion int64) (ManagementState, error) {
	return m.rotateDelegationSigningKey(ctx, version, delegationVersion, "")
}
func (m *Manager) EmergencyDelegationSigningKey(ctx context.Context, version, delegationVersion int64, kid string) (ManagementState, error) {
	return m.rotateDelegationSigningKey(ctx, version, delegationVersion, kid)
}
func (m *Manager) rotateDelegationSigningKey(ctx context.Context, version, delegationVersion int64, compromised string) (ManagementState, error) {
	key, err := rsa.GenerateKey(rand.Reader, 3072)
	if err != nil {
		return ManagementState{}, err
	}
	var result ManagementState
	err = m.configDB(ctx).Transaction(func(tx *gorm.DB) error {
		row, err := m.read(tx, "SHARE")
		if err != nil {
			return err
		}
		if row.Version != version {
			return ErrConflict
		}
		cfg, err := m.decode(row)
		if err != nil {
			return err
		}
		if err = servicedelegation.RotateSigningKey(tx, key, delegationVersion, compromised); err != nil {
			if errors.Is(err, servicedelegation.ErrConflict) {
				return ErrConflict
			}
			var v *servicedelegation.ValidationError
			if errors.As(err, &v) {
				return invalid(v.Message)
			}
			return err
		}
		result, err = m.state(row)
		if err == nil {
			result.Delegation, result.DelegationVersion, err = servicedelegation.View(tx, cfg.Clients)
		}
		return err
	})
	return result, err
}

func delegationBudgets(db *gorm.DB) error {
	if db.Dialector.Name() != "postgres" {
		return nil
	}
	if e := db.Exec("SET LOCAL lock_timeout = '500ms'").Error; e != nil {
		return e
	}
	return db.Exec("SET LOCAL statement_timeout = '2s'").Error
}
