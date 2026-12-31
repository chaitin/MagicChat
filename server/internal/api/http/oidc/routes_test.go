package oidc

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"app/internal/application/account"
	"app/internal/application/oidcprovider"
	"app/internal/auth"
	"app/internal/config"
	"app/internal/store"

	"github.com/glebarez/sqlite"
	"github.com/go-jose/go-jose/v3"
	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

type authenticator struct {
	db          *gorm.DB
	id, subject string
}

func (a authenticator) AuthenticateSession(ctx context.Context, token string) (account.AuthenticatedSession, error) {
	var p store.UserSession
	if err := a.db.WithContext(ctx).First(&p, "id = ?", a.id).Error; err != nil {
		return account.AuthenticatedSession{}, err
	}
	return account.AuthenticatedSession{ID: a.id, Account: account.Account{ID: a.subject}}, nil
}
func TestRoutesAuthenticateBeforeProviderTransaction(t *testing.T) {
	t.Setenv("MAGICDOC_TEST_CROSS_SITE_LOGIN", "true")
	db, e := gorm.Open(sqlite.Open("file:"+uuid.NewString()+"?mode=memory&cache=shared"), &gorm.Config{})
	if e != nil {
		t.Fatal(e)
	}
	sqlDB, _ := db.DB()
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = sqlDB.Close() })
	if e := db.AutoMigrate(&store.User{}, &store.UserSession{}, &store.OIDCRecord{}, &store.OIDCClientLock{}); e != nil {
		t.Fatal(e)
	}
	key, _ := rsa.GenerateKey(rand.Reader, 2048)
	secretHash, _ := bcrypt.GenerateFromPassword([]byte("test-client-secret"), bcrypt.MinCost)
	cfg := &config.OIDCConfig{Issuer: "https://10.10.6.234:8443", SigningKeys: []jose.JSONWebKey{{Key: key, KeyID: "op", Algorithm: "RS256", Use: "sig"}}, TokenSecret: strings.Repeat("ab", 32), Clients: []config.OIDCClient{{ID: "docs", RedirectURIs: []string{"https://docs.example/callback"}, Scopes: []string{"openid", "profile"}, ClientSecretHash: string(secretHash)}}}
	provider, e := oidcprovider.New(db, cfg)
	if e != nil {
		t.Fatal(e)
	}
	user := store.User{ID: uuid.NewString(), Name: "Test", Email: "oidc@example.test", PasswordHash: "unused", Status: store.UserStatusActive}
	if e := db.Create(&user).Error; e != nil {
		t.Fatal(e)
	}
	parent := store.UserSession{ID: uuid.NewString(), UserID: user.ID, TokenHash: strings.Repeat("a", 64), ExpiresAt: time.Now().Add(time.Hour), CreatedAt: time.Now().Add(-time.Minute), LastSeenAt: time.Now()}
	if e := db.Create(&parent).Error; e != nil {
		t.Fatal(e)
	}
	router := echo.New()
	Register(router, provider, authenticator{db, parent.ID, user.ID})
	hash := sha256.Sum256([]byte(strings.Repeat("v", 64)))
	q := url.Values{"client_id": {"docs"}, "redirect_uri": {"https://docs.example/callback"}, "response_type": {"code"}, "scope": {"openid profile"}, "state": {"random-state-value"}, "nonce": {"random-nonce-value"}, "code_challenge": {base64.RawURLEncoding.EncodeToString(hash[:])}, "code_challenge_method": {"S256"}}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	r := httptest.NewRequest("GET", cfg.Issuer+"/oidc/authorize?"+q.Encode(), nil).WithContext(ctx)
	r.AddCookie(&http.Cookie{Name: "user_session", Value: "cookie"})
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, r)
	if rec.Code != 303 {
		t.Fatalf("authorize %d %s", rec.Code, rec.Body.String())
	}
	if ctx.Err() != nil {
		t.Fatal("database authentication deadlocked with transaction")
	}
	// Cross-site iframe navigation omits user_session but still presents the
	// workspace-seeded OIDC cookie. It must issue a code for the same parent.
	embedded := httptest.NewRequest("GET", cfg.Issuer+"/oidc/authorize?"+q.Encode(), nil).WithContext(ctx)
	embedded.Header.Set("Sec-Fetch-Site", "cross-site")
	embedded.AddCookie(&http.Cookie{Name: auth.OIDCBrowserSessionCookie, Value: "cookie"})
	embeddedResult := httptest.NewRecorder()
	router.ServeHTTP(embeddedResult, embedded)
	callback, err := url.Parse(embeddedResult.Header().Get("Location"))
	if err != nil || embeddedResult.Code != 303 || callback.Host != "docs.example" || callback.Query().Get("code") == "" {
		t.Fatal("embedded OIDC failed to reuse the existing parent login")
	}
	for _, path := range []string{"/.well-known/openid-configuration", "/oidc/jwks"} {
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest("GET", cfg.Issuer+path, nil))
		if rec.Code != 200 {
			t.Fatalf("route %s: %d", path, rec.Code)
		}
		if strings.Contains(rec.Body.String(), `"d":`) {
			t.Fatal("private key exposed")
		}
	}
	for _, browser := range []bool{false, true} {
		rec := httptest.NewRecorder()
		r := httptest.NewRequest("POST", cfg.Issuer+"/api/client/auth/oidc-bootstrap", strings.NewReader("{}"))
		r.Header.Set("Content-Type", "application/json")
		if browser {
			r.Header.Set("Authorization", "Bearer native-token")
			r.Header.Set("Origin", cfg.Issuer)
		}
		router.ServeHTTP(rec, r)
		if rec.Code != 401 {
			t.Fatal("bootstrap accepted browser request")
		}
	}
	// The auxiliary cookie must not revive an expired parent session.
	if err := db.Model(&parent).Update("expires_at", time.Now().Add(-time.Minute)).Error; err != nil {
		t.Fatal(err)
	}
	expiredRequest := httptest.NewRequest("GET", cfg.Issuer+"/oidc/authorize?"+q.Encode(), nil)
	expiredRequest.AddCookie(&http.Cookie{Name: auth.OIDCBrowserSessionCookie, Value: "cookie"})
	expiredResult := httptest.NewRecorder()
	router.ServeHTTP(expiredResult, expiredRequest)
	expiredTarget, _ := url.Parse(expiredResult.Header().Get("Location"))
	if expiredTarget != nil && expiredTarget.Query().Get("code") != "" {
		t.Fatal("OIDC-only cookie revived expired parent login")
	}
}

func TestManagedRoutesUseLiveDatabaseConfiguration(t *testing.T) {
	db, err := gorm.Open(sqlite.Open("file:"+uuid.NewString()+"?mode=memory&cache=shared"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	pool, _ := db.DB()
	pool.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = pool.Close() })
	if err := db.AutoMigrate(&store.User{}, &store.UserSession{}, &store.OIDCRecord{}, &store.OIDCClientLock{}, &store.OIDCSettings{}, &store.ServiceDelegationSettings{}, &store.ServiceDelegationSenderKey{}, &store.ServiceDelegationOrigin{}, &store.ServiceDelegationTarget{}, &store.ServiceDelegationToken{}, &store.ServiceDelegationProofReplay{}); err != nil {
		t.Fatal(err)
	}
	user := store.User{ID: uuid.NewString(), Name: "OIDC", Email: "managed@example.test", PasswordHash: "unused", Status: store.UserStatusActive}
	if err := db.Create(&user).Error; err != nil {
		t.Fatal(err)
	}
	parent := store.UserSession{ID: uuid.NewString(), UserID: user.ID, TokenHash: strings.Repeat("d", 64), ExpiresAt: time.Now().Add(time.Hour), CreatedAt: time.Now().Add(-time.Minute), LastSeenAt: time.Now()}
	if err := db.Create(&parent).Error; err != nil {
		t.Fatal(err)
	}
	manager := oidcprovider.NewManager(db, "https://chat.example")
	router := echo.New()
	RegisterManaged(router, manager, authenticator{db, parent.ID, user.ID})
	get := func(path string) *httptest.ResponseRecorder {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		r := httptest.NewRequest("GET", "https://chat.example"+path, nil).WithContext(ctx)
		r.AddCookie(&http.Cookie{Name: "user_session", Value: "valid"})
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, r)
		return rec
	}
	if rec := get("/.well-known/openid-configuration"); rec.Code != 503 {
		t.Fatalf("disabled discovery %d", rec.Code)
	}
	state, err := manager.Get(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	client := config.OIDCClient{ID: "docs", RedirectURIs: []string{"https://docs.example/callback"}, Scopes: []string{"openid", "profile"}}
	state, err = manager.SaveClient(context.Background(), state.Version, client, true)
	if err != nil {
		t.Fatal(err)
	}
	state, err = manager.SetEnabled(context.Background(), state.Version, true)
	if err != nil {
		t.Fatal(err)
	}
	if rec := get("/.well-known/openid-configuration"); rec.Code != 200 {
		t.Fatalf("enabled discovery %d %s", rec.Code, rec.Body.String())
	}
	hash := sha256.Sum256([]byte(strings.Repeat("v", 64)))
	q := url.Values{"client_id": {"docs"}, "redirect_uri": {"https://docs.example/callback"}, "response_type": {"code"}, "scope": {"openid profile"}, "state": {"random-state-value"}, "nonce": {"random-nonce-value"}, "code_challenge": {base64.RawURLEncoding.EncodeToString(hash[:])}, "code_challenge_method": {"S256"}}
	rec := get("/oidc/authorize?" + q.Encode())
	if rec.Code != 303 {
		t.Fatalf("managed authorize %d %s", rec.Code, rec.Body.String())
	}
	u, _ := url.Parse(rec.Header().Get("Location"))
	if u.Query().Get("code") == "" {
		t.Fatal("managed authorize did not issue code")
	}
	if _, err := manager.SetEnabled(context.Background(), state.Version, false); err != nil {
		t.Fatal(err)
	}
	if rec := get("/oidc/authorize?" + q.Encode()); rec.Code != 503 {
		t.Fatal("managed route kept disabled config alive")
	}
	if rec := get("/oidc/jwks"); rec.Code != 200 {
		t.Fatal("disabling login hid verification keys needed by logout")
	}
}

func TestIntegrationRoutesAreRegisteredAndRequireBearerTokens(t *testing.T) {
	db, err := gorm.Open(sqlite.Open("file:"+uuid.NewString()+"?mode=memory&cache=shared"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&store.User{}, &store.UserSession{}, &store.OIDCRecord{}, &store.OIDCClientLock{}, &store.OIDCSettings{}, &store.ServiceDelegationSettings{}, &store.ServiceDelegationSenderKey{}, &store.ServiceDelegationOrigin{}, &store.ServiceDelegationTarget{}, &store.ServiceDelegationToken{}, &store.ServiceDelegationProofReplay{}); err != nil {
		t.Fatal(err)
	}
	key, _ := rsa.GenerateKey(rand.Reader, 2048)
	hash, _ := bcrypt.GenerateFromPassword([]byte("secret"), bcrypt.MinCost)
	cfg := &config.OIDCConfig{Issuer: "https://chat.example", SigningKeys: []jose.JSONWebKey{{Key: key, KeyID: "op", Algorithm: "RS256", Use: "sig"}}, TokenSecret: strings.Repeat("ab", 32), Clients: []config.OIDCClient{{ID: "docs", RedirectURIs: []string{"https://docs.example/callback"}, Scopes: []string{"openid"}, ClientSecretHash: string(hash)}}}
	provider, err := oidcprovider.New(db, cfg)
	if err != nil {
		t.Fatal(err)
	}
	router := echo.New()
	Register(router, provider, authenticator{db: db})
	for _, endpoint := range []struct{ method, path string }{
		{"GET", "/integrations/v1/users"}, {"GET", "/integrations/v1/groups"}, {"GET", "/integrations/v1/projects"},
		{"POST", "/integrations/v1/memberships/check"}, {"POST", "/integrations/v1/project-relationships/check"}, {"POST", "/integrations/v1/notifications"}, {"POST", "/integrations/v1/conversations/direct"},
	} {
		r := httptest.NewRequest(endpoint.method, endpoint.path, strings.NewReader("{}"))
		r.AddCookie(&http.Cookie{Name: "user_session", Value: "not-an-oidc-token"})
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != 401 || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s %s: %d %s", endpoint.method, endpoint.path, w.Code, w.Body.String())
		}
	}
}

type disconnectedWriter struct{ *httptest.ResponseRecorder }

func (w disconnectedWriter) Write([]byte) (int, error) { return 0, io.ErrClosedPipe }

func TestCommittedNotificationPublishesWhenHTTPWriteFails(t *testing.T) {
	rec := httptest.NewRecorder()
	rec.WriteHeader(http.StatusCreated)
	_, _ = rec.WriteString("{}")
	c := echo.New().NewContext(httptest.NewRequest(http.MethodPost, "/integrations/v1/notifications", nil), disconnectedWriter{httptest.NewRecorder()})
	published := 0
	if err := writeCommittedResponse(c, rec, []func(){func() { published++ }}); err != io.ErrClosedPipe {
		t.Fatalf("write result %v", err)
	}
	if published != 1 {
		t.Fatalf("published %d times", published)
	}
}
