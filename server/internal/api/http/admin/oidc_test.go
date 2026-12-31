package admin

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"app/internal/application/adminauth"
	"app/internal/application/oidcprovider"
	"app/internal/application/servicedelegation"
	"app/internal/config"
	"app/internal/store"
	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
	"gorm.io/gorm"
)

func oidcAdminRouter(t *testing.T, origin string) (*echo.Echo, *oidcprovider.Manager, *gorm.DB, *http.Cookie) {
	t.Helper()
	db, err := gorm.Open(sqlite.Open("file:"+uuid.NewString()+"?mode=memory&cache=shared"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, _ := db.DB()
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.AutoMigrate(&store.AdminSession{}, &store.User{}, &store.UserSession{}, &store.OIDCRecord{}, &store.OIDCClientLock{}, &store.OIDCSettings{}, &store.ServiceDelegationSettings{}, &store.ServiceDelegationSenderKey{}, &store.ServiceDelegationOrigin{}, &store.ServiceDelegationTarget{}, &store.ServiceDelegationToken{}, &store.ServiceDelegationProofReplay{}); err != nil {
		t.Fatal(err)
	}
	manager := oidcprovider.NewManager(db, "https://chat.example")
	auth := adminauth.NewService(adminauth.Dependencies{DB: db, Password: "oidc-test-password"})
	api := NewAuthAPI(auth, auth)
	router := echo.New()
	api.RegisterPublicRoutes(router)
	NewOIDCAPI(manager, origin).RegisterRoutes(router.Group("/api/admin", api.RequireSession))
	login, err := auth.Login(context.Background(), adminauth.LoginCommand{Email: "admin", Password: "oidc-test-password"})
	if err != nil {
		t.Fatal(err)
	}
	return router, manager, db, &http.Cookie{Name: AdminSessionCookieName, Value: login.Session.Token}
}
func TestOIDCAdminAuthenticationValidationAndNoSecrets(t *testing.T) {
	const origin = "https://chat.example:1443"
	router, manager, _, cookie := oidcAdminRouter(t, origin)
	call := func(method, path, body, origin string, authenticated bool) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "https://chat.example:1443/api/admin/oidc"+path, strings.NewReader(body))
		if authenticated {
			req.AddCookie(cookie)
		}
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec
	}
	if rec := call("GET", "", "", "", false); rec.Code != 401 {
		t.Fatal("unauthenticated admin read")
	}
	if rec := call("PUT", "", `{"expected_version":1,"enabled":true}`, "https://evil.example", true); rec.Code != 403 {
		t.Fatalf("cross-origin write %d", rec.Code)
	}
	if rec := call("PUT", "", `{"expected_version":1,"enabled":true}`, "", true); rec.Code != 403 {
		t.Fatal("write without origin proof")
	}
	state, err := manager.Get(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	rec := call("PUT", "", fmt.Sprintf(`{"expected_version":%d,"enabled":true}`, state.Version), origin, true)
	if rec.Code != 200 {
		t.Fatalf("enable %d %s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), `"d":`) || strings.Contains(rec.Body.String(), "token_secret") {
		t.Fatal("private server material leaked")
	}
	state, _ = manager.Get(context.Background())
	if !state.Enabled || len(state.SigningKeys.Keys) != 1 {
		t.Fatal("enable did not initialize keys")
	}
	client := config.OIDCClient{ID: "docs", Name: "MagicDoc", RedirectURIs: []string{"http://10.10.4.141:18084/studio/auth/callback"}, PostLogoutRedirectURIs: []string{"http://10.10.4.141:18084/studio/login"}, BackchannelLogoutURI: "http://10.10.4.141:18084/auth/logout-notice", Scopes: []string{"openid", "profile"}}
	input := map[string]any{"expected_version": state.Version, "client": client}
	body, _ := json.Marshal(input)
	rec = call("POST", "/clients", string(body), origin, true)
	if rec.Code != 201 {
		t.Fatalf("create %d %s", rec.Code, rec.Body.String())
	}
	var created struct {
		Data struct {
			ClientSecret string `json:"client_secret"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil || len(created.Data.ClientSecret) < 40 {
		t.Fatal("create did not return generated secret")
	}
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("secret response can be cached")
	}
	if strings.Contains(call("GET", "", "", "", true).Body.String(), created.Data.ClientSecret) {
		t.Fatal("read exposed client secret")
	}
	rec = call("POST", "/clients", string(body), origin, true)
	if rec.Code != 409 {
		t.Fatalf("stale write %d %s", rec.Code, rec.Body.String())
	}
	state, _ = manager.Get(context.Background())
	resetBody := fmt.Sprintf(`{"expected_version":%d}`, state.Version)
	if rec := call("POST", "/clients/docs/reset-secret", resetBody, "https://evil.example", true); rec.Code != 403 {
		t.Fatal("cross-origin reset accepted")
	}
	if rec := call("POST", "/clients/docs/reset-secret", resetBody, origin, false); rec.Code != 401 {
		t.Fatal("unauthenticated reset accepted")
	}
	rec = call("POST", "/clients/docs/reset-secret", resetBody, origin, true)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"client_secret":`) || strings.Contains(rec.Body.String(), "client_secret_hash") {
		t.Fatalf("reset response: %d %s", rec.Code, rec.Body.String())
	}
	if rec := call("POST", "/clients/docs/reset-secret", resetBody, origin, true); rec.Code != 409 {
		t.Fatal("stale reset accepted")
	}
	state, _ = manager.Get(context.Background())
	client.ClientSecretHash = "injected-hash"
	input["expected_version"] = state.Version
	input["client"] = client
	body, _ = json.Marshal(input)
	rec = call("PUT", "/clients/docs", string(body), origin, true)
	if rec.Code != 400 {
		t.Fatalf("client secret injection %d %s", rec.Code, rec.Body.String())
	}
	rec = call("PUT", "", fmt.Sprintf(`{"expected_version":%d,"enabled":false,"signing_keys":[]}`, state.Version), origin, true)
	if rec.Code != 400 {
		t.Fatal("admin attempted signing key injection accepted")
	}
	rec = call("DELETE", "/clients/docs", fmt.Sprintf(`{"expected_version":%d}`, state.Version), origin, true)
	if rec.Code != 200 {
		t.Fatalf("delete %d %s", rec.Code, rec.Body.String())
	}
}

func TestOIDCProductionOriginRemainsStrict(t *testing.T) {
	api := NewOIDCAPI(nil, "https://chat.example:1443")
	for _, tc := range []struct {
		name, origin, referer, site string
		trusted                     bool
	}{
		{name: "production", origin: "https://chat.example:1443", site: "same-origin", trusted: true},
		{name: "production referer", referer: "https://chat.example:1443/settings/oidc", trusted: true},
		{name: "unadapted local development", origin: "http://localhost:20060", site: "same-origin"},
		{name: "unadapted local referer", referer: "http://localhost:20060/settings/oidc", site: "same-origin"},
		{name: "cross site", origin: "https://evil.example", site: "cross-site"},
		{name: "cross site with production header", origin: "https://chat.example:1443", site: "cross-site"},
		{name: "same site different origin", origin: "https://chat.example", site: "same-site"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest("PUT", "https://chat.example:1443/api/admin/oidc", nil)
			if tc.origin != "" {
				req.Header.Set("Origin", tc.origin)
			}
			if tc.referer != "" {
				req.Header.Set("Referer", tc.referer)
			}
			if tc.site != "" {
				req.Header.Set("Sec-Fetch-Site", tc.site)
			}
			c := echo.New().NewContext(req, httptest.NewRecorder())
			if got := api.trustedWrite(c); got != tc.trusted {
				t.Fatalf("trusted=%v want %v", got, tc.trusted)
			}
		})
	}
}

func TestOIDCDelegationStrictModesAndIndependentVersion(t *testing.T) {
	const origin = "https://chat.example"
	router, manager, _, cookie := oidcAdminRouter(t, origin)
	call := func(body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("PUT", origin+"/api/admin/oidc", strings.NewReader(body))
		r.Header.Set("Origin", origin)
		r.Header.Set("Content-Type", "application/json")
		r.AddCookie(cookie)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, r)
		return rec
	}
	for _, body := range []string{
		`{"enabled":false}`, `{"expected_version":1,"enabled":false,"enabled":true}`, `{"expected_version":1,"enabled":false,"Enabled":true}`, `{"expected_version":1,"expected_delegation_version":1,"enabled":false,"delegation":{}}`,
		`{"expected_version":1,"delegation":{}}`, `{"expected_version":1,"expected_delegation_version":1,"delegation":null}`, `{"expected_version":1,"enabled":false,"reapprove_clients":[]}`,
		`{"expected_version":1,"expected_delegation_version":1,"delegation":{"enabled":false,"unexpected":true}}`,
		`{"expected_version":1,"expected_delegation_version":1,"delegation":{"enabled":false,"policies":[]}}`,
	} {
		if rec := call(body); rec.Code != 400 {
			t.Fatalf("accepted %s: %d %s", body, rec.Code, rec.Body.String())
		}
	}
	before, e := manager.Get(context.Background())
	if e != nil {
		t.Fatal(e)
	}
	body := fmt.Sprintf(`{"expected_version":%d,"expected_delegation_version":%d,"delegation":{"enabled":false,"senders":[],"resources":[]}}`, before.Version, before.DelegationVersion)
	if rec := call(body); rec.Code != 200 {
		t.Fatalf("save %d %s", rec.Code, rec.Body.String())
	}
	after, _ := manager.Get(context.Background())
	if after.Version != before.Version || after.DelegationVersion != before.DelegationVersion+1 {
		t.Fatal("versions not independent")
	}
	if rec := call(body); rec.Code != 409 {
		t.Fatalf("stale save %d", rec.Code)
	}
}

func TestOIDCDelegationMigrationNeedsExplicitConsent(t *testing.T) {
	const origin = "https://chat.example"
	router, manager, db, cookie := oidcAdminRouter(t, origin)
	ctx := context.Background()
	initial, err := manager.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	client := config.OIDCClient{ID: "source", RedirectURIs: []string{"https://source.example/callback"}, Scopes: []string{"openid"}}
	state, err := manager.SaveClient(ctx, initial.Version, client, true)
	if err != nil {
		t.Fatal(err)
	}
	input := servicedelegation.Config{Enabled: true, Senders: []servicedelegation.Sender{{ClientID: "source"}}}
	state, err = manager.SaveDelegation(ctx, state.Version, state.DelegationVersion, input, nil)
	if err != nil {
		t.Fatal(err)
	}
	row, _, err := servicedelegation.ReadSettings(db, "")
	if err != nil {
		t.Fatal(err)
	}
	var legacy map[string]any
	if err := json.Unmarshal([]byte(row.Payload), &legacy); err != nil {
		t.Fatal(err)
	}
	delete(legacy, "access_model")
	legacy["config"].(map[string]any)["policies"] = []any{}
	data, _ := json.Marshal(legacy)
	if err := db.Model(&row).Update("payload", string(data)).Error; err != nil {
		t.Fatal(err)
	}
	call := func(confirm bool) *httptest.ResponseRecorder {
		body, _ := json.Marshal(map[string]any{"expected_version": state.Version, "expected_delegation_version": state.DelegationVersion, "delegation": input, "confirm_access_model": confirm})
		req := httptest.NewRequest("PUT", origin+"/api/admin/oidc", strings.NewReader(string(body)))
		req.Header.Set("Origin", origin)
		req.Header.Set("Content-Type", "application/json")
		req.AddCookie(cookie)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec
	}
	if rec := call(false); rec.Code != 400 {
		t.Fatalf("implicit migration approval: %d %s", rec.Code, rec.Body.String())
	}
	if rec := call(true); rec.Code != 200 {
		t.Fatalf("explicit migration confirmation failed: %d %s", rec.Code, rec.Body.String())
	}
	after, err := manager.Get(ctx)
	if err != nil || !after.Delegation.Enabled || after.Delegation.ApprovalRequired {
		t.Fatal("HTTP confirmation did not persist access model")
	}
}

func TestOIDCDelegationRotationRequiresCurrentDelegationVersion(t *testing.T) {
	const origin = "https://chat.example"
	router, manager, _, cookie := oidcAdminRouter(t, origin)
	state, err := manager.Get(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	state, err = manager.SetEnabled(context.Background(), state.Version, true)
	if err != nil {
		t.Fatal(err)
	}
	call := func(body map[string]any) *httptest.ResponseRecorder {
		data, _ := json.Marshal(body)
		req := httptest.NewRequest("POST", origin+"/api/admin/oidc/signing-keys/rotate", strings.NewReader(string(data)))
		req.Header.Set("Origin", origin)
		req.Header.Set("Content-Type", "application/json")
		req.AddCookie(cookie)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec
	}
	body := map[string]any{"expected_version": state.Version, "purpose": "delegation"}
	if rec := call(body); rec.Code != 400 {
		t.Fatalf("unversioned rotation accepted: %d", rec.Code)
	}
	body["expected_delegation_version"] = state.DelegationVersion
	if rec := call(body); rec.Code != 200 {
		t.Fatalf("current rotation rejected: %d %s", rec.Code, rec.Body.String())
	}
	if rec := call(body); rec.Code != 409 {
		t.Fatalf("stale rotation accepted: %d %s", rec.Code, rec.Body.String())
	}
	after, err := manager.Get(context.Background())
	if err != nil || after.DelegationVersion != state.DelegationVersion+1 {
		t.Fatal("stale HTTP rotation modified delegation authority")
	}
}
