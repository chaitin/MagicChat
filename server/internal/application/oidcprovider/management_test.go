package oidcprovider

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"app/internal/config"
	"app/internal/store"

	"github.com/google/uuid"
)

func mustState(t *testing.T, m *Manager) ManagementState {
	t.Helper()
	state, err := m.Get(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return state
}
func registerManaged(t *testing.T, f *fixture, m *Manager) ManagementState {
	t.Helper()
	state := mustState(t, m)
	state, err := m.SaveClient(context.Background(), state.Version, f.s.Config.Clients[0], true)
	if err != nil {
		t.Fatal(err)
	}
	f.clientSecret = state.ClientSecret
	state, err = m.SetEnabled(context.Background(), state.Version, true)
	if err != nil {
		t.Fatal(err)
	}
	return state
}
func managedTokens(t *testing.T, m *Manager, f *fixture) map[string]any {
	t.Helper()
	var result map[string]any
	err := m.WithProvider(context.Background(), func(s *Service, ctx context.Context) error { f.s = s; return nil })
	if err != nil {
		t.Fatal(err)
	}
	// The fixture uses exactly the same persistent provider storage; this helper
	// creates tokens while the request-facing manager is tested independently.
	result = f.exchange(t, f.code(t))
	return result
}
func checkManaged(t *testing.T, m *Manager, token string, want int) {
	t.Helper()
	err := m.WithProvider(context.Background(), func(s *Service, ctx context.Context) error {
		r := httptest.NewRequest("GET", s.Config.Issuer+"/oidc/userinfo", nil).WithContext(ctx)
		r.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		s.Userinfo(rec, r)
		if rec.Code != want {
			t.Errorf("userinfo %d, want %d: %s", rec.Code, want, rec.Body.String())
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
func TestManagedConfigurationImmediateRevocationAndRestart(t *testing.T) {
	f := setup(t)
	m := NewManager(f.db, f.s.Config.Issuer)
	other := NewManager(f.db, f.s.Config.Issuer)
	initial := mustState(t, m)
	if initial.Enabled || len(initial.SigningKeys.Keys) > 0 {
		t.Fatal("new provider must default disabled")
	}
	if err := m.WithProvider(context.Background(), func(*Service, context.Context) error { return nil }); !errors.Is(err, ErrDisabled) {
		t.Fatal("disabled provider accepted requests")
	}
	state := registerManaged(t, f, m)
	tokens := managedTokens(t, m, f)
	access := tokens["access_token"].(string)
	checkManaged(t, other, access, 200)
	raw, _ := json.Marshal(state)
	if strings.Contains(string(raw), `"d":`) || strings.Contains(string(raw), "token_secret") {
		t.Fatal("admin response leaked server secrets")
	}
	row := store.OIDCSettings{}
	if e := f.db.First(&row, 1).Error; e != nil {
		t.Fatal(e)
	}
	var stored config.OIDCConfig
	if e := json.Unmarshal([]byte(row.Payload), &stored); e != nil {
		t.Fatal(e)
	}
	if stored.SigningKeys[0].IsPublic() {
		t.Fatal("server private key not persisted")
	}
	if _, err := m.SetEnabled(context.Background(), state.Version-1, false); !errors.Is(err, ErrConflict) {
		t.Fatal("stale administrator update accepted")
	}
	client := state.Clients[0]
	client.Disabled = true
	state, err := m.SaveClient(context.Background(), state.Version, client, false)
	if err != nil {
		t.Fatal(err)
	}
	checkManaged(t, other, access, 401)
	client = state.Clients[0]
	client.Disabled = false
	state, err = m.SaveClient(context.Background(), state.Version, client, false)
	if err != nil {
		t.Fatal(err)
	}
	checkManaged(t, NewManager(f.db, f.s.Config.Issuer), access, 401)
	newTokens := managedTokens(t, m, f)
	checkManaged(t, other, newTokens["access_token"].(string), 200)
	if tokens["id_token"] == newTokens["id_token"] {
		t.Fatal("new login did not get new identity token")
	}
	state, err = m.SetEnabled(context.Background(), state.Version, false)
	if err != nil {
		t.Fatal(err)
	}
	if err := other.WithProvider(context.Background(), func(*Service, context.Context) error { return nil }); !errors.Is(err, ErrDisabled) {
		t.Fatal("other replica ignored disable")
	}
	state, err = m.SetEnabled(context.Background(), state.Version, true)
	if err != nil {
		t.Fatal(err)
	}
	checkManaged(t, other, newTokens["access_token"].(string), 401)
	state, err = m.DeleteClient(context.Background(), state.Version, client.ID)
	if err != nil || len(state.Clients) != 0 {
		t.Fatalf("delete: %v", err)
	}
	client.Generation = 0
	state, err = m.SaveClient(context.Background(), state.Version, client, true)
	if err != nil {
		t.Fatal(err)
	}
	checkManaged(t, other, newTokens["access_token"].(string), 401)
	if state.Clients[0].Generation <= client.Generation {
		t.Fatal("generation not advanced")
	}
}
func TestLegacyIntegrationIDDoesNotAffectOIDCClients(t *testing.T) {
	f := setup(t)
	m := NewManager(f.db, f.s.Config.Issuer)
	state := registerManaged(t, f, m)
	tokens := managedTokens(t, m, f)
	var row store.OIDCSettings
	if err := f.db.First(&row, 1).Error; err != nil {
		t.Fatal(err)
	}
	var payload map[string]json.RawMessage
	if err := json.Unmarshal([]byte(row.Payload), &payload); err != nil {
		t.Fatal(err)
	}
	var clients []map[string]json.RawMessage
	if err := json.Unmarshal(payload["clients"], &clients); err != nil {
		t.Fatal(err)
	}
	clients[0]["integration_id"] = json.RawMessage(`"legacy-docs"`)
	payload["clients"], _ = json.Marshal(clients)
	legacy, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.db.Model(&row).Update("payload", string(legacy)).Error; err != nil {
		t.Fatal(err)
	}
	// Loading old registrations must preserve credentials, keys and active tokens.
	restarted := NewManager(f.db, f.s.Config.Issuer)
	loaded := mustState(t, restarted)
	if loaded.Clients[0].ID != state.Clients[0].ID || !loaded.Clients[0].SecretConfigured || loaded.SigningKeys.Keys[0].KeyID != state.SigningKeys.Keys[0].KeyID {
		t.Fatal("legacy configuration lost its registration or keys")
	}
	public, _ := json.Marshal(loaded)
	if strings.Contains(string(public), "integration_id") {
		t.Fatal("removed field exposed in management response")
	}
	checkManaged(t, restarted, tokens["access_token"].(string), 200)
	// A normal save drops the obsolete field without resetting the provider.
	if _, err := restarted.SetEnabled(context.Background(), loaded.Version, true); err != nil {
		t.Fatal(err)
	}
	if err := f.db.First(&row, 1).Error; err != nil {
		t.Fatal(err)
	}
	if strings.Contains(row.Payload, "integration_id") {
		t.Fatal("obsolete field persisted after save")
	}
	checkManaged(t, NewManager(f.db, f.s.Config.Issuer), tokens["access_token"].(string), 200)
}

func TestManagedValidationAndKeyRotation(t *testing.T) {
	f := setup(t)
	m := NewManager(f.db, f.s.Config.Issuer)
	state := registerManaged(t, f, m)
	tokens := managedTokens(t, m, f)
	before := state.SigningKeys.Keys[0].KeyID
	state, err := m.RotateSigningKey(context.Background(), state.Version)
	if err != nil {
		t.Fatal(err)
	}
	if state.SigningKeys.Keys[0].KeyID == before || len(state.SigningKeys.Keys) != 2 {
		t.Fatal("rotation lost previous public key")
	}
	checkManaged(t, m, tokens["access_token"].(string), 200)
	var refreshed map[string]any
	err = m.WithProvider(context.Background(), func(s *Service, ctx context.Context) error { f.s = s; return nil })
	if err != nil {
		t.Fatal(err)
	}
	refreshed = tokensMap(t, f.post(t, "/oidc/token", url.Values{"grant_type": {"refresh_token"}, "refresh_token": {tokens["refresh_token"].(string)}}))
	if refreshed["id_token"] == nil {
		t.Fatal("refresh after rotation failed")
	}
	client := state.Clients[0]
	client.RedirectURIs = []string{"https://evil.example/callback#fragment"}
	if _, err := m.SaveClient(context.Background(), state.Version, client, false); err == nil {
		t.Fatal("unsafe callback accepted")
	}
	if mustState(t, m).Version != state.Version {
		t.Fatal("invalid write changed configuration")
	}
}
func tokensMap(t *testing.T, r *httptest.ResponseRecorder) map[string]any { return tokens(t, r) }

func TestDocumentIntegrationsFollowRegistrationAndProviderOrigin(t *testing.T) {
	f := setup(t)
	m := NewManager(f.db, f.s.Config.Issuer)
	state := registerManaged(t, f, m)
	ids, err := m.DocumentIntegrations(context.Background(), []string{"https://docs.example"})
	if err != nil || len(ids) != 1 || ids[0] != "magicdoc" {
		t.Fatalf("registered integration: %v %v", ids, err)
	}
	ids, err = m.DocumentIntegrations(context.Background(), []string{"https://DOCS.EXAMPLE:443"})
	if err != nil || len(ids) != 1 {
		t.Fatalf("equivalent document origin did not resolve: %v %v", ids, err)
	}
	ids, err = m.DocumentIntegrations(context.Background(), []string{"https://other.example"})
	if err != nil || len(ids) != 0 {
		t.Fatalf("other provider exposed integrations: %v %v", ids, err)
	}
	if _, err = m.SetEnabled(context.Background(), state.Version, false); err != nil {
		t.Fatal(err)
	}
	ids, err = m.DocumentIntegrations(context.Background(), []string{"https://docs.example"})
	if err != nil || len(ids) != 0 {
		t.Fatalf("disabled identity provider resolved cards: %v %v", ids, err)
	}
}

func TestDocumentLoginNavigationExposesEnabledOriginsWithoutSecrets(t *testing.T) {
	f := setup(t)
	if f.db.Dialector.Name() == "sqlite" {
		if err := f.db.AutoMigrate(&store.ThirdPartyLoginProvider{}); err != nil {
			t.Fatal(err)
		}
	}
	for _, enabled := range []bool{true, false} {
		row := store.ThirdPartyLoginProvider{ID: uuid.NewString(), Key: fmt.Sprintf("provider-%t", enabled), Name: "SSO", Enabled: enabled, Type: "oidc", ClientID: "private-client", ClientSecret: "private-secret", Scopes: json.RawMessage(`[]`), Config: json.RawMessage(`{"authorize_url":"https://sso.example/auth?client_id=private-client","token_url":"https://private.internal/token"}`)}
		if err := f.db.Create(&row).Error; err != nil {
			t.Fatal(err)
		}
	}
	providers, err := NewManager(f.db, f.s.Config.Issuer).DocumentLoginProviders(context.Background())
	if err != nil || len(providers) != 1 || providers[0]["key"] != "provider-true" || providers[0]["origin"] != "https://sso.example" || len(providers[0]) != 2 {
		t.Fatalf("unsafe navigation metadata: %#v %v", providers, err)
	}
}

func TestPostgresManagedConfigurationLocksAndConcurrentWrites(t *testing.T) {
	if os.Getenv("POSTGRES_TEST_DSN") == "" {
		t.Skip("POSTGRES_TEST_DSN not configured")
	}
	f := setup(t)
	pool, _ := f.db.DB()
	pool.SetMaxOpenConns(8)
	m := NewManager(f.db, f.s.Config.Issuer)
	other := NewManager(f.db, f.s.Config.Issuer)
	state := registerManaged(t, f, m)
	activeTokens := managedTokens(t, m, f)
	checkManaged(t, other, activeTokens["access_token"].(string), 200)
	inside := make(chan struct{})
	release := make(chan struct{})
	requestDone := make(chan error, 1)
	go func() {
		requestDone <- other.WithProvider(context.Background(), func(*Service, context.Context) error { close(inside); <-release; return nil })
	}()
	<-inside
	writeDone := make(chan error, 1)
	go func() { _, err := m.SetEnabled(context.Background(), state.Version, false); writeDone <- err }()
	select {
	case err := <-writeDone:
		close(release)
		t.Fatalf("config update bypassed active shared lock: %v", err)
	case <-time.After(100 * time.Millisecond):
	}
	close(release)
	if err := <-requestDone; err != nil {
		t.Fatal(err)
	}
	if err := <-writeDone; err != nil {
		t.Fatal(err)
	}
	state = mustState(t, m)
	if _, err := m.SetEnabled(context.Background(), state.Version, true); err != nil {
		t.Fatal(err)
	}
	checkManaged(t, other, activeTokens["access_token"].(string), 401)
	state = mustState(t, m)
	outcomes := make(chan error, 2)
	for _, manager := range []*Manager{m, other} {
		go func(manager *Manager) {
			client := state.Clients[0]
			client.Name = "Concurrent edit"
			_, err := manager.SaveClient(context.Background(), state.Version, client, false)
			outcomes <- err
		}(manager)
	}
	wins, conflicts := 0, 0
	for range 2 {
		err := <-outcomes
		if err == nil {
			wins++
		} else if errors.Is(err, ErrConflict) {
			conflicts++
		} else {
			t.Fatal(err)
		}
	}
	if wins != 1 || conflicts != 1 {
		t.Fatalf("writes succeeded=%d conflicts=%d", wins, conflicts)
	}
}

func TestManagerNotificationScopesNeedNoApplication(t *testing.T) {
	f := setup(t)
	manager := NewManager(f.db, f.s.Config.Issuer)
	state := mustState(t, manager)
	client := config.OIDCClient{ID: "notifier", Name: "Document service", RedirectURIs: []string{"https://docs.example/callback"}, Scopes: []string{"openid", "messages.documents.send", "messages.notifications.send"}}
	result, err := manager.SaveClient(context.Background(), state.Version, client, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Clients) != 1 || result.Clients[0].ID != "notifier" {
		t.Fatal("notification client not saved")
	}
}
