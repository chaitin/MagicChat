package oidcprovider

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"app/internal/config"
	"app/internal/store"

	"golang.org/x/crypto/bcrypt"
)

func TestClientSecretAuthentication(t *testing.T) {
	f := setup(t)
	discovery := httptest.NewRecorder()
	f.s.Discovery(discovery, httptest.NewRequest("GET", f.s.Config.Issuer+"/.well-known/openid-configuration", nil))
	var metadata map[string]any
	if err := json.Unmarshal(discovery.Body.Bytes(), &metadata); err != nil {
		t.Fatal(err)
	}
	methods, ok := metadata["token_endpoint_auth_methods_supported"].([]any)
	if !ok || len(methods) != 1 || methods[0] != "client_secret_basic" || metadata["token_endpoint_auth_signing_alg_values_supported"] != nil {
		t.Fatal("incorrect discovery authentication methods")
	}
	for _, path := range []string{"/oidc/token", "/oidc/revoke"} {
		for _, tc := range []struct {
			name   string
			change func(*http.Request, url.Values)
		}{
			{"missing", func(r *http.Request, _ url.Values) { r.Header.Del("Authorization") }},
			{"wrong secret", func(r *http.Request, _ url.Values) { r.SetBasicAuth("magicdoc", "wrong") }},
			{"empty secret", func(r *http.Request, _ url.Values) { r.SetBasicAuth("magicdoc", "") }},
			{"unknown client", func(r *http.Request, _ url.Values) { r.SetBasicAuth("unknown", f.clientSecret) }},
			{"mixed secret", func(_ *http.Request, v url.Values) { v.Set("client_secret", f.clientSecret) }},
			{"mismatched id", func(_ *http.Request, v url.Values) { v.Set("client_id", "other") }},
			{"jwt", func(_ *http.Request, v url.Values) {
				v.Set("client_assertion_type", "urn:ietf:params:oauth:client-assertion-type:jwt-bearer")
				v.Set("client_assertion", "legacy-jwt")
			}},
			{"query secret", func(r *http.Request, _ url.Values) { r.URL.RawQuery = "client_secret=wrong" }},
		} {
			t.Run(path+"/"+tc.name, func(t *testing.T) {
				v := url.Values{"grant_type": {"client_credentials"}, "scope": {"identity.sessions.check"}, "token": {"unknown"}}
				r := httptest.NewRequest("POST", f.s.Config.Issuer+path, nil)
				r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
				r.SetBasicAuth("magicdoc", f.clientSecret)
				tc.change(r, v)
				r.Body = io.NopCloser(strings.NewReader(v.Encode()))
				rec := httptest.NewRecorder()
				handler := f.s.Token
				if path == "/oidc/revoke" {
					handler = f.s.Revoke
				}
				f.s.Atomic(handler)(rec, r)
				if rec.Code != 401 || !strings.Contains(rec.Body.String(), "invalid_client") {
					t.Fatalf("authentication: %d %s", rec.Code, rec.Body.String())
				}
			})
		}
	}
	// Basic client IDs use OAuth form encoding, including reserved characters.
	f.s.Config.Clients[0].ID = "docs+test:service"
	v := url.Values{"grant_type": {"client_credentials"}, "scope": {"identity.sessions.check"}}
	r := httptest.NewRequest("POST", f.s.Config.Issuer+"/oidc/token", strings.NewReader(v.Encode()))
	r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	r.SetBasicAuth(url.QueryEscape(f.s.Config.Clients[0].ID), url.QueryEscape(f.clientSecret))
	rec := httptest.NewRecorder()
	f.s.Atomic(f.s.Token)(rec, r)
	tokens(t, rec)
	var lock store.OIDCClientLock
	if err := f.db.First(&lock, "id = ?", f.s.Config.Clients[0].ID).Error; err != nil {
		t.Fatal("Basic identity did not select client lock", err)
	}
}

func TestManagedSecretLifecycle(t *testing.T) {
	f := setup(t)
	m := NewManager(f.db, f.s.Config.Issuer)
	registerManaged(t, f, m)
	initialSecret := f.clientSecret
	managedTokens(t, m, f)
	state := mustState(t, m)
	if state.ClientSecret != "" || !state.Clients[0].SecretConfigured || state.Clients[0].ClientSecretHash != "" {
		t.Fatal("ordinary read exposes credentials or loses configured status")
	}
	var row store.OIDCSettings
	if err := f.db.First(&row, 1).Error; err != nil {
		t.Fatal(err)
	}
	var stored config.OIDCConfig
	if err := json.Unmarshal([]byte(row.Payload), &stored); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(row.Payload, initialSecret) || bcrypt.CompareHashAndPassword([]byte(stored.Clients[0].ClientSecretHash), []byte(initialSecret)) != nil {
		t.Fatal("secret was not stored as a hash")
	}
	var records []store.OIDCRecord
	f.db.Find(&records)
	for _, record := range records {
		if strings.Contains(record.Payload, initialSecret) || strings.Contains(record.Payload, stored.Clients[0].ClientSecretHash) {
			t.Fatal("grant leaked credentials")
		}
	}
	client := state.Clients[0]
	client.Name = "Edited"
	state, err := m.SaveClient(context.Background(), state.Version, client, false)
	if err != nil || state.ClientSecret != "" {
		t.Fatalf("edit: %v", err)
	}
	// Editing metadata must preserve the secret.
	active := managedTokens(t, m, f)
	before := state.Version
	state, err = m.ResetClientSecret(context.Background(), state.Version, client.ID)
	if err != nil || len(state.ClientSecret) < 40 || state.ClientSecret == initialSecret || state.ClientID != client.ID {
		t.Fatalf("reset: %v", err)
	}
	if _, err := m.ResetClientSecret(context.Background(), before, client.ID); !errors.Is(err, ErrConflict) {
		t.Fatal("stale reset accepted")
	}
	newSecret := state.ClientSecret
	other := NewManager(f.db, f.s.Config.Issuer)
	checkManaged(t, other, active["access_token"].(string), 401)
	if err := other.WithProvider(context.Background(), func(s *Service, _ context.Context) error { f.s = s; return nil }); err != nil {
		t.Fatal(err)
	}
	if rec := f.post(t, "/oidc/token", url.Values{"grant_type": {"client_credentials"}, "scope": {"identity.sessions.check"}}); rec.Code != 401 {
		t.Fatal("old secret remains usable")
	}
	f.clientSecret = newSecret
	managedTokens(t, other, f)
	state = mustState(t, other)
	if state.ClientSecret != "" || state.Clients[0].ClientSecretHash != "" {
		t.Fatal("reset secret leaked on later read")
	}
}

func TestLegacyRegistrationRequiresSecretReset(t *testing.T) {
	f := setup(t)
	cfg := *f.s.Config
	cfg.Clients = append([]config.OIDCClient(nil), cfg.Clients...)
	cfg.Clients[0].ClientSecretHash = ""
	data, _ := json.Marshal(cfg)
	// Persist the legacy JWKS shape from pre-upgrade databases.
	var legacy map[string]any
	_ = json.Unmarshal(data, &legacy)
	legacy["clients"].([]any)[0].(map[string]any)["jwks"] = map[string]any{"keys": []any{cfg.SigningKeys[0].Public()}}
	data, _ = json.Marshal(legacy)
	m := NewManager(f.db, cfg.Issuer)
	mustState(t, m) // PostgreSQL migrations seed this row; SQLite starts empty.
	if err := m.configDB(context.Background()).Model(&store.OIDCSettings{}).Where("id = ?", 1).Updates(map[string]any{"enabled": true, "payload": string(data)}).Error; err != nil {
		t.Fatal(err)
	}
	state := mustState(t, m)
	if len(state.Clients) != 1 || state.Clients[0].SecretConfigured {
		t.Fatal("legacy registration lost or marked ready")
	}
	if err := m.WithProvider(context.Background(), func(s *Service, _ context.Context) error { f.s = s; return nil }); err != nil {
		t.Fatal(err)
	}
	if rec := f.post(t, "/oidc/token", url.Values{"grant_type": {"client_credentials"}, "scope": {"identity.sessions.check"}}); rec.Code != 401 {
		t.Fatal("legacy registration authenticated without reset")
	}
	state, err := m.ResetClientSecret(context.Background(), state.Version, "magicdoc")
	if err != nil {
		t.Fatal(err)
	}
	f.clientSecret = state.ClientSecret
	managedTokens(t, m, f)
}
