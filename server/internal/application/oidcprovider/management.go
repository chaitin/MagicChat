package oidcprovider

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"app/internal/application/servicedelegation"
	"app/internal/config"
	"app/internal/store"

	"github.com/go-jose/go-jose/v3"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"gorm.io/gorm/logger"
)

var ErrDisabled = errors.New("OIDC 未启用")
var ErrConflict = errors.New("配置已更新，请刷新页面后重试")
var ErrClientNotFound = errors.New("OIDC 客户端不存在")

type ValidationError struct{ Message string }

func (e *ValidationError) Error() string { return e.Message }
func invalid(message string) error       { return &ValidationError{Message: message} }

type ManagementState struct {
	Delegation        servicedelegation.State `json:"delegation"`
	DelegationVersion int64                   `json:"delegation_version"`
	Version           int64                   `json:"version"`
	Enabled           bool                    `json:"enabled"`
	Issuer            string                  `json:"issuer"`
	DiscoveryURL      string                  `json:"discovery_url"`
	JWKSURL           string                  `json:"jwks_url"`
	SigningKeys       jose.JSONWebKeySet      `json:"signing_keys"`
	Clients           []config.OIDCClient     `json:"clients"`
	ClientSecret      string                  `json:"client_secret,omitempty"`
	ClientID          string                  `json:"client_id,omitempty"`
}

// Manager shares registrations and keys through the database. Configuration
// updates take an exclusive row lock; protocol requests hold a shared lock until
// commit, so no replica can issue tokens from a withdrawn registration.
type Manager struct {
	delegationReplay servicedelegation.ReplayGuard
	db               *gorm.DB
	issuer           string
	mu               sync.Mutex
	cachedVersion    int64
	cached           *Service
}

func NewManager(db *gorm.DB, issuer string) *Manager { return &Manager{db: db, issuer: issuer} }

// Only registrations for this document provider may resolve its resource links.
// Client ID is also the integration ID; no separate mapping can drift.
func (m *Manager) DocumentIntegrations(ctx context.Context, origins []string) ([]string, error) {
	state, err := m.Get(ctx)
	if err != nil {
		return nil, err
	}
	ids := []string{}
	allowed := map[string]bool{}
	for _, raw := range origins {
		if value := documentOrigin(raw); value != "" {
			allowed[value] = true
		}
	}
	if !state.Enabled {
		return ids, nil
	}
	for _, client := range state.Clients {
		if client.Disabled || !client.SecretConfigured || !validDocumentIntegrationID(client.ID) {
			continue
		}
		for _, raw := range client.RedirectURIs {
			if allowed[documentOrigin(raw)] {
				ids = append(ids, client.ID)
				break
			}
		}
	}
	slices.Sort(ids)
	return ids, nil
}

// Expose only navigation metadata for enabled identity providers, never credentials.
func (m *Manager) DocumentLoginProviders(ctx context.Context) ([]map[string]string, error) {
	var rows []store.ThirdPartyLoginProvider
	if err := m.db.WithContext(ctx).Select("key", "config").Where("enabled = ?", true).Order("key ASC").Find(&rows).Error; err != nil {
		return nil, err
	}
	providers := []map[string]string{}
	for _, row := range rows {
		var cfg struct {
			AuthorizeURL string `json:"authorize_url"`
		}
		if json.Unmarshal(row.Config, &cfg) != nil {
			continue
		}
		u, err := url.Parse(cfg.AuthorizeURL)
		if err == nil && u.User == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Hostname() != "" {
			providers = append(providers, map[string]string{"key": row.Key, "origin": u.Scheme + "://" + u.Host})
		}
	}
	return providers, nil
}

func documentOrigin(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.Hostname() == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return ""
	}
	host := strings.ToLower(u.Hostname())
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	if port := u.Port(); port != "" {
		n, err := strconv.Atoi(port)
		if err != nil || n < 0 || n > 65535 {
			return ""
		}
		if !((u.Scheme == "http" && n == 80) || (u.Scheme == "https" && n == 443)) {
			host += ":" + strconv.Itoa(n)
		}
	}
	return u.Scheme + "://" + host
}
func (m *Manager) configDB(ctx context.Context) *gorm.DB {
	// A failed SQL statement must never print signing keys in GORM parameter logs.
	return m.db.WithContext(ctx).Session(&gorm.Session{Logger: logger.Default.LogMode(logger.Silent)})
}
func (m *Manager) read(tx *gorm.DB, strength string) (store.OIDCSettings, error) {
	var row store.OIDCSettings
	query := func() *gorm.DB {
		q := tx.Session(&gorm.Session{})
		if strength != "" {
			q = q.Clauses(clause.Locking{Strength: strength})
		}
		return q
	}
	err := query().First(&row, "id = ?", 1).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		row = store.OIDCSettings{ID: 1, Version: 1, Payload: "{}", UpdatedAt: time.Now().UTC()}
		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&row).Error; err != nil {
			return row, err
		}
		err = query().First(&row, "id = ?", 1).Error
	}
	return row, err
}
func (m *Manager) decode(row store.OIDCSettings) (config.OIDCConfig, error) {
	var cfg config.OIDCConfig
	if err := json.Unmarshal([]byte(row.Payload), &cfg); err != nil {
		return cfg, fmt.Errorf("invalid stored OIDC configuration")
	}
	if cfg.Issuer != "" && cfg.Issuer != m.issuer {
		return cfg, fmt.Errorf("OIDC issuer 与当前公开地址不一致")
	}
	cfg.Issuer = m.issuer
	for i := range cfg.Clients {
		cfg.Clients[i].ServiceType = cfg.Clients[i].EffectiveServiceType()
	}
	return cfg, nil
}
func (m *Manager) state(row store.OIDCSettings) (ManagementState, error) {
	cfg, err := m.decode(row)
	if err != nil {
		return ManagementState{}, err
	}
	state := ManagementState{Version: row.Version, Enabled: row.Enabled, Issuer: m.issuer, DiscoveryURL: m.issuer + "/.well-known/openid-configuration", JWKSURL: m.issuer + "/oidc/jwks", SigningKeys: jose.JSONWebKeySet{Keys: []jose.JSONWebKey{}}, Clients: cfg.Clients}
	if state.Clients == nil {
		state.Clients = []config.OIDCClient{}
	}
	for i := range state.Clients {
		state.Clients[i].SecretConfigured = state.Clients[i].ClientSecretHash != ""
		state.Clients[i].ClientSecretHash = ""
	}
	for _, k := range cfg.SigningKeys {
		state.SigningKeys.Keys = append(state.SigningKeys.Keys, k.Public())
	}
	return state, nil
}
func (m *Manager) Get(ctx context.Context) (ManagementState, error) {
	row, err := m.read(m.configDB(ctx), "")
	if err != nil {
		return ManagementState{}, err
	}
	// Build the delegation view from authoritative registrations. The public
	// client list produced by state has already had credential hashes removed.
	cfg, err := m.decode(row)
	if err != nil {
		return ManagementState{}, err
	}
	state, err := m.state(row)
	if err == nil {
		state.Delegation, state.DelegationVersion, err = servicedelegation.View(m.configDB(ctx), cfg.Clients)
	}
	return state, err
}
func ensureKeys(cfg *config.OIDCConfig) error {
	if len(cfg.SigningKeys) > 0 {
		return nil
	}
	key, err := rsa.GenerateKey(rand.Reader, 3072)
	if err != nil {
		return err
	}
	secret := make([]byte, 32)
	if _, err := rand.Read(secret); err != nil {
		return err
	}
	cfg.SigningKeys = []jose.JSONWebKey{{Key: key, KeyID: uuid.NewString(), Algorithm: "RS256", Use: "sig"}}
	cfg.TokenSecret = hex.EncodeToString(secret)
	return nil
}
func (m *Manager) mutate(ctx context.Context, version int64, change func(*store.OIDCSettings, *config.OIDCConfig, *gorm.DB) error) (ManagementState, error) {
	var result ManagementState
	err := m.configDB(ctx).Transaction(func(tx *gorm.DB) error {
		row, err := m.read(tx, "UPDATE")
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
		if err := change(&row, &cfg, tx); err != nil {
			return err
		}
		if len(cfg.SigningKeys) > 0 {
			if err := cfg.Validate(); err != nil {
				return invalid(err.Error())
			}
		}
		data, err := json.Marshal(cfg)
		if err != nil {
			return err
		}
		row.Payload = string(data)
		row.Version++
		row.UpdatedAt = time.Now().UTC()
		if err := tx.Model(&store.OIDCSettings{}).Where("id = ?", 1).Updates(map[string]any{"payload": row.Payload, "enabled": row.Enabled, "version": row.Version, "updated_at": row.UpdatedAt}).Error; err != nil {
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
func (m *Manager) SetEnabled(ctx context.Context, version int64, enabled bool) (ManagementState, error) {
	return m.mutate(ctx, version, func(row *store.OIDCSettings, cfg *config.OIDCConfig, tx *gorm.DB) error {
		if enabled {
			if err := ensureKeys(cfg); err != nil {
				return err
			}
		}
		if row.Enabled != enabled {
			for i := range cfg.Clients {
				if err := revokeClient(tx, cfg.Clients[i].ID); err != nil {
					return err
				}
				cfg.Clients[i].Generation = row.Version + 1
			}
		}
		row.Enabled = enabled
		return nil
	})
}
func normalizeClient(c config.OIDCClient) config.OIDCClient {
	c.ID = strings.TrimSpace(c.ID)
	c.Name = strings.TrimSpace(c.Name)
	if c.Name == "" {
		c.Name = c.ID
	}
	clean := func(v []string) []string {
		result := []string{}
		for _, s := range v {
			if s = strings.TrimSpace(s); s != "" && !slices.Contains(result, s) {
				result = append(result, s)
			}
		}
		return result
	}
	c.RedirectURIs = clean(c.RedirectURIs)
	c.PostLogoutRedirectURIs = clean(c.PostLogoutRedirectURIs)
	c.Scopes = clean(c.Scopes)
	c.ServiceScopes = clean(c.ServiceScopes)
	c.BackchannelLogoutURI = strings.TrimSpace(c.BackchannelLogoutURI)
	return c
}
func (m *Manager) SaveClient(ctx context.Context, version int64, input config.OIDCClient, create bool) (ManagementState, error) {
	input = normalizeClient(input)
	if !input.ValidServiceType() {
		return ManagementState{}, invalid("客户端服务类型无效")
	}
	if len(input.ID) > 120 || len(input.Name) > 120 || strings.ContainsAny(input.ID, "/\\?# \t\r\n") || len(input.RedirectURIs) > 20 || len(input.PostLogoutRedirectURIs) > 20 {
		return ManagementState{}, invalid("客户端标识或回调地址数量无效")
	}
	var secret string
	state, err := m.mutate(ctx, version, func(row *store.OIDCSettings, cfg *config.OIDCConfig, tx *gorm.DB) error {
		if err := ensureKeys(cfg); err != nil {
			return err
		}
		index := -1
		for i, c := range cfg.Clients {
			if c.ID == input.ID {
				index = i
				break
			}
		}
		if create && index >= 0 {
			return ErrConflict
		}
		if !create && index < 0 {
			return ErrClientNotFound
		}
		var previous config.OIDCClient
		if index >= 0 {
			previous = cfg.Clients[index]
		}
		if input.ServiceType == "" {
			input.ServiceType = config.OIDCServiceGeneral
			if index >= 0 {
				input.ServiceType = cfg.Clients[index].EffectiveServiceType()
			}
		}
		if index >= 0 && cfg.Clients[index].EffectiveServiceType() != input.ServiceType {
			if err := servicedelegation.RemoveClientResource(tx, input.ID); err != nil {
				return err
			}
		}
		if index < 0 {
			// The original settings lock is exclusive here. Delegation saves take it
			// shared before their own lock, making the namespace check atomic in both directions.
			_, delegation, err := servicedelegation.ReadSettings(tx, "SHARE")
			if err != nil {
				return err
			}
			for _, resource := range delegation.Config.Resources {
				if resource.Audience == input.ID {
					return invalid("客户端 ID 与已有目标 API 标识冲突")
				}
			}
		}
		input.SecretConfigured = false
		if index < 0 {
			input.InstanceID = uuid.NewString()
			input.CredentialGeneration = uuid.NewString()
		} else {
			input.InstanceID = cfg.Clients[index].InstanceID
			input.CredentialGeneration = cfg.Clients[index].CredentialGeneration
			if !cfg.Clients[index].Disabled && input.Disabled {
				input.CredentialGeneration = uuid.NewString()
				if err := servicedelegation.RetireClientKeys(tx, input.InstanceID); err != nil {
					return err
				}
			}
		}
		if index < 0 {
			var err error
			secret, input.ClientSecretHash, err = generateClientSecret()
			if err != nil {
				return err
			}
		} else {
			input.ClientSecretHash = cfg.Clients[index].ClientSecretHash
		}
		input.Generation = row.Version + 1
		if index < 0 {
			cfg.Clients = append(cfg.Clients, input)
		} else {
			cfg.Clients[index] = input
		}
		if err := cfg.Validate(); err != nil {
			return invalid(err.Error())
		}
		_, delegation, err := servicedelegation.ReadSettings(tx, "SHARE")
		if err != nil {
			return err
		}
		if err := servicedelegation.ValidateSenderJWKSChange(cfg.Clients, delegation, previous, input); err != nil {
			return invalid(err.Error())
		}
		if err := servicedelegation.InvalidateSenderJWKSOnCallbackChange(tx, previous, input); err != nil {
			return err
		}
		return revokeClient(tx, input.ID)
	})
	if err != nil {
		return ManagementState{}, err
	}
	state.ClientSecret, state.ClientID = secret, input.ID
	return state, nil
}

func generateClientSecret() (string, string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", "", err
	}
	secret := base64.RawURLEncoding.EncodeToString(raw)
	hash, err := bcrypt.GenerateFromPassword([]byte(secret), bcrypt.DefaultCost)
	return secret, string(hash), err
}

func (m *Manager) ResetClientSecret(ctx context.Context, version int64, id string) (ManagementState, error) {
	secret, hash, err := generateClientSecret()
	if err != nil {
		return ManagementState{}, err
	}
	state, err := m.mutate(ctx, version, func(row *store.OIDCSettings, cfg *config.OIDCConfig, tx *gorm.DB) error {
		i := slices.IndexFunc(cfg.Clients, func(c config.OIDCClient) bool { return c.ID == id })
		if i < 0 {
			return ErrClientNotFound
		}
		cfg.Clients[i].ClientSecretHash = hash
		cfg.Clients[i].CredentialGeneration = uuid.NewString()
		if err := servicedelegation.RetireClientKeys(tx, cfg.Clients[i].InstanceID); err != nil {
			return err
		}
		cfg.Clients[i].Generation = row.Version + 1
		return revokeClient(tx, id)
	})
	if err != nil {
		return ManagementState{}, err
	}
	state.ClientSecret, state.ClientID = secret, id
	return state, nil
}
func (m *Manager) DeleteClient(ctx context.Context, version int64, id string) (ManagementState, error) {
	return m.mutate(ctx, version, func(_ *store.OIDCSettings, cfg *config.OIDCConfig, tx *gorm.DB) error {
		i := slices.IndexFunc(cfg.Clients, func(c config.OIDCClient) bool { return c.ID == id })
		if i < 0 {
			return ErrClientNotFound
		}
		if err := servicedelegation.RetireClientKeys(tx, cfg.Clients[i].InstanceID); err != nil {
			return err
		}
		cfg.Clients = slices.Delete(cfg.Clients, i, i+1)
		return revokeClient(tx, id)
	})
}
func (m *Manager) RotateSigningKey(ctx context.Context, version int64) (ManagementState, error) {
	// Generate before taking the write lock; a conflicting administrator edit is
	// rejected by version and the unused key is discarded.
	key, err := rsa.GenerateKey(rand.Reader, 3072)
	if err != nil {
		return ManagementState{}, err
	}
	return m.mutate(ctx, version, func(_ *store.OIDCSettings, cfg *config.OIDCConfig, _ *gorm.DB) error {
		if err := ensureKeys(cfg); err != nil {
			return err
		}
		keys := []jose.JSONWebKey{{Key: key, KeyID: uuid.NewString(), Algorithm: "RS256", Use: "sig"}}
		for _, old := range cfg.SigningKeys {
			keys = append(keys, old.Public())
		}
		cfg.SigningKeys = keys
		return nil
	})
}
func revokeClient(tx *gorm.DB, id string) error {
	var parents []store.OIDCRecord
	if err := tx.Where("kind = ? AND client_id = ? AND active = ?", "parent", id, true).Find(&parents).Error; err != nil {
		return err
	}
	for _, p := range parents {
		job := store.OIDCRecord{Kind: "logout-notice", Key: p.Key, ClientID: p.ClientID, Subject: p.Subject, ParentID: p.ParentID, Active: true, ExpiresAt: time.Now().Add(24 * time.Hour), Payload: p.Payload}
		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&job).Error; err != nil {
			return err
		}
	}
	return tx.Model(&store.OIDCRecord{}).Where("client_id = ? AND kind NOT IN ?", id, []string{"logout-notice", "assertion"}).Update("active", false).Error
}
func (m *Manager) provider(row store.OIDCSettings) (*Service, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.cached != nil && m.cachedVersion == row.Version {
		return m.cached, nil
	}
	cfg, err := m.decode(row)
	if err != nil {
		return nil, err
	}
	if len(cfg.SigningKeys) == 0 {
		return nil, ErrDisabled
	}
	clients := []config.OIDCClient{}
	if row.Enabled {
		for _, c := range cfg.Clients {
			if !c.Disabled {
				clients = append(clients, c)
			}
		}
	}
	cfg.Clients = clients
	provider, err := newProvider(m.db, &cfg)
	if err != nil {
		return nil, err
	}
	provider.delegationEnabled = true
	provider.delegationReplay = &m.delegationReplay
	m.cached = provider
	m.cachedVersion = row.Version
	return provider, nil
}
func (m *Manager) WithProvider(ctx context.Context, operation func(*Service, context.Context) error) error {
	return m.withProvider(ctx, false, operation)
}

// Verification keys remain available after disabling login so relying parties
// can still verify revocation notifications and previously issued tokens.
func (m *Manager) WithVerificationProvider(ctx context.Context, operation func(*Service, context.Context) error) error {
	return m.withProvider(ctx, true, operation)
}
func (m *Manager) withProvider(ctx context.Context, allowDisabled bool, operation func(*Service, context.Context) error) error {
	return m.configDB(ctx).Transaction(func(tx *gorm.DB) error {
		row, err := m.read(tx, "SHARE")
		if err != nil {
			return err
		}
		if !row.Enabled && !allowDisabled {
			return ErrDisabled
		}
		provider, err := m.provider(row)
		if err != nil {
			return err
		}
		return operation(provider, context.WithValue(ctx, transactionKey{}, tx))
	})
}
func (m *Manager) RunWorker(ctx context.Context) {
	jwksDone := make(chan struct{})
	go func() { defer close(jwksDone); m.runDelegationJWKS(ctx) }()
	defer func() { <-jwksDone }()
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			_ = m.SweepLogout(ctx)
			if err := servicedelegation.Cleanup(ctx, m.configDB(ctx)); err != nil {
				slog.WarnContext(ctx, "delegation cleanup unavailable")
			}
		}
	}
}

// SweepLogout uses the same shared configuration lock as protocol requests.
// New registrations cannot race an older snapshot's revocation decisions.
func (m *Manager) SweepLogout(ctx context.Context) error {
	var provider *Service
	err := m.WithVerificationProvider(ctx, func(s *Service, ctx context.Context) error { provider = s; return s.queueInvalidParents(ctx) })
	if err != nil {
		return err
	}
	provider.deliverLogout(ctx)
	return nil
}
