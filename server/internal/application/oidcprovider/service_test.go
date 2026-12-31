package oidcprovider

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"app/internal/config"
	"app/internal/store"

	"github.com/glebarez/sqlite"
	"github.com/go-jose/go-jose/v3"
	jwtv5 "github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

type fixture struct {
	s            *Service
	db           *gorm.DB
	clientSecret string
	parent       store.UserSession
	user         store.User
}

func setup(t *testing.T) *fixture {
	t.Helper()
	db, e := fixtureDB(t)
	if e != nil {
		t.Fatal(e)
	}
	sqlDB, _ := db.DB()
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = sqlDB.Close() })
	if db.Dialector.Name() == "sqlite" {
		if e := db.AutoMigrate(&store.User{}, &store.UserSession{}, &store.OIDCRecord{}, &store.OIDCClientLock{}, &store.OIDCSettings{}, &store.ServiceDelegationSettings{}, &store.ServiceDelegationSenderKey{}, &store.ServiceDelegationOrigin{}, &store.ServiceDelegationTarget{}, &store.ServiceDelegationToken{}, &store.ServiceDelegationProofReplay{}); e != nil {
			t.Fatal(e)
		}
	}
	op, _ := rsa.GenerateKey(rand.Reader, 2048)
	hash, _ := bcrypt.GenerateFromPassword([]byte("test-client-secret"), bcrypt.MinCost)
	cfg := &config.OIDCConfig{Issuer: "https://chat.example", SigningKeys: []jose.JSONWebKey{{Key: op, KeyID: "op-1", Algorithm: "RS256", Use: "sig"}}, TokenSecret: strings.Repeat("ab", 32), Clients: []config.OIDCClient{{ID: "magicdoc", RedirectURIs: []string{"https://docs.example/callback"}, PostLogoutRedirectURIs: []string{"https://docs.example/bye"}, Scopes: []string{"openid", "profile", "email", "directory.users.read"}, ServiceScopes: []string{"identity.sessions.check"}, ClientSecretHash: string(hash)}}}
	s, e := New(db, cfg)
	if e != nil {
		t.Fatal(e)
	}
	u := store.User{ID: uuid.NewString(), Email: "oidc@example.test", Name: "Alice", PasswordHash: "unused", Status: store.UserStatusActive, CreatedAt: time.Now(), UpdatedAt: time.Now()}
	p := store.UserSession{ID: uuid.NewString(), UserID: u.ID, TokenHash: strings.Repeat("a", 64), ExpiresAt: time.Now().Add(48 * time.Hour), CreatedAt: time.Now().Add(-time.Hour), LastSeenAt: time.Now()}
	if e := db.Create(&u).Error; e != nil {
		t.Fatal(e)
	}
	if e := db.Create(&p).Error; e != nil {
		t.Fatal(e)
	}
	return &fixture{s: s, db: db, clientSecret: "test-client-secret", parent: p, user: u}
}

func fixtureDB(t *testing.T) (*gorm.DB, error) {
	t.Helper()
	dsn := os.Getenv("POSTGRES_TEST_DSN")
	if dsn == "" {
		return gorm.Open(sqlite.Open("file:"+uuid.NewString()+"?mode=memory&cache=shared"), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	}
	base, e := store.OpenPostgres(dsn)
	if e != nil {
		return nil, e
	}
	sqlBase, _ := base.DB()
	t.Cleanup(func() { _ = sqlBase.Close() })
	schema := "oidc_test_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if e := base.Exec(`CREATE SCHEMA "` + schema + `"`).Error; e != nil {
		return nil, e
	}
	t.Cleanup(func() { _ = base.Exec(`DROP SCHEMA "` + schema + `" CASCADE`).Error })
	u, e := url.Parse(dsn)
	if e != nil {
		return nil, e
	}
	q := u.Query()
	q.Set("search_path", schema)
	u.RawQuery = q.Encode()
	db, e := store.OpenPostgres(u.String())
	if e != nil {
		return nil, e
	}
	if e := store.RunGooseMigrations(db, "postgres", "../../../migrations"); e != nil {
		return nil, e
	}
	return db, nil
}

const verifier = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-._~"

func authorizeQuery() url.Values {
	hash := sha256.Sum256([]byte(verifier))
	return url.Values{"client_id": {"magicdoc"}, "redirect_uri": {"https://docs.example/callback"}, "response_type": {"code"}, "scope": {"openid profile"}, "state": {"unguessable-state-123"}, "nonce": {"unguessable-nonce-123"}, "code_challenge": {base64.RawURLEncoding.EncodeToString(hash[:])}, "code_challenge_method": {"S256"}}
}
func (f *fixture) authorize(t *testing.T, q url.Values) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	r := httptest.NewRequest("GET", f.s.Config.Issuer+"/oidc/authorize?"+q.Encode(), nil)
	f.s.Atomic(func(w http.ResponseWriter, r *http.Request) { f.s.Authorize(w, r, f.parent.ID) })(rec, r)
	return rec
}
func (f *fixture) code(t *testing.T) string {
	t.Helper()
	rec := f.authorize(t, authorizeQuery())
	u, _ := url.Parse(rec.Header().Get("Location"))
	if rec.Code != 303 && rec.Code != 302 || u.Query().Get("code") == "" {
		t.Fatalf("authorize %d %s %s", rec.Code, rec.Body.String(), rec.Header().Get("Location"))
	}
	if u.Query().Get("state") != "unguessable-state-123" {
		t.Fatal("state lost")
	}
	return u.Query().Get("code")
}
func (f *fixture) post(t *testing.T, path string, v url.Values) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest("POST", f.s.Config.Issuer+path, strings.NewReader(v.Encode()))
	r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	r.SetBasicAuth(url.QueryEscape("magicdoc"), url.QueryEscape(f.clientSecret))
	rec := httptest.NewRecorder()
	handler := f.s.Token
	if path == "/oidc/revoke" {
		handler = f.s.Revoke
	}
	f.s.Atomic(handler)(rec, r)
	return rec
}
func tokens(t *testing.T, r *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	if r.Code != 200 {
		t.Fatalf("token response %d %s", r.Code, r.Body.String())
	}
	var v map[string]any
	if e := json.Unmarshal(r.Body.Bytes(), &v); e != nil {
		t.Fatal(e)
	}
	return v
}
func (f *fixture) exchange(t *testing.T, code string) map[string]any {
	return tokens(t, f.post(t, "/oidc/token", url.Values{"grant_type": {"authorization_code"}, "code": {code}, "redirect_uri": {"https://docs.example/callback"}, "code_verifier": {verifier}}))
}
func (f *fixture) userinfo(token string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("GET", "https://chat.example/oidc/userinfo", nil)
	r.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	f.s.Userinfo(rec, r)
	return rec
}

func TestCodeFlowRefreshAndReplay(t *testing.T) {
	f := setup(t)
	code := f.code(t)
	v := f.exchange(t, code)
	parsed, e := jwtv5.Parse(v["id_token"].(string), func(t *jwtv5.Token) (any, error) {
		if t.Header["kid"] != "op-1" {
			return nil, fmt.Errorf("missing kid")
		}
		return f.s.Config.SigningKeys[0].Public().Key, nil
	}, jwtv5.WithValidMethods([]string{"RS256"}), jwtv5.WithIssuer(f.s.Config.Issuer), jwtv5.WithAudience("magicdoc"))
	if e != nil {
		t.Fatal(e)
	}
	c := parsed.Claims.(jwtv5.MapClaims)
	if c["sub"] != f.user.ID || c["nonce"] != "unguessable-nonce-123" || c["sid"] != f.s.SID("magicdoc", f.parent.ID) {
		t.Fatalf("claims: %v", c)
	}
	if r := f.userinfo(v["access_token"].(string)); r.Code != 200 || strings.Contains(r.Body.String(), "email") {
		t.Fatalf("userinfo scope: %d %s", r.Code, r.Body.String())
	}
	refreshed := tokens(t, f.post(t, "/oidc/token", url.Values{"grant_type": {"refresh_token"}, "refresh_token": {v["refresh_token"].(string)}}))
	if refreshed["refresh_token"] == v["refresh_token"] {
		t.Fatal("refresh not rotated")
	}
	rec := f.post(t, "/oidc/token", url.Values{"grant_type": {"refresh_token"}, "refresh_token": {v["refresh_token"].(string)}})
	if rec.Code == 200 {
		t.Fatal("refresh replay accepted")
	}
	if rec := f.userinfo(refreshed["access_token"].(string)); rec.Code != 401 {
		t.Fatalf("replay did not revoke family: %s", rec.Body.String())
	}
	if rec := f.post(t, "/oidc/token", url.Values{"grant_type": {"refresh_token"}, "refresh_token": {refreshed["refresh_token"].(string)}}); rec.Code == 200 {
		t.Fatal("family still refreshable")
	}
	restarted, e := New(f.db, f.s.Config)
	if e != nil {
		t.Fatal(e)
	}
	f.s = restarted
	rec = f.post(t, "/oidc/token", url.Values{"grant_type": {"authorization_code"}, "code": {code}, "redirect_uri": {"https://docs.example/callback"}, "code_verifier": {verifier}})
	if rec.Code == 200 {
		t.Fatal("code replay after restart")
	}
}
func TestAuthorizeValidation(t *testing.T) {
	f := setup(t)
	for _, tc := range []struct{ field, value string }{{"redirect_uri", "https://evil.example/callback"}, {"redirect_uri", "https://docs.example/callback?extra=yes"}, {"code_challenge_method", "plain"}, {"code_challenge", ""}, {"state", ""}, {"nonce", ""}, {"scope", "openid identity.sessions.check"}, {"response_type", "token"}} {
		t.Run(tc.field+tc.value, func(t *testing.T) {
			q := authorizeQuery()
			q.Set(tc.field, tc.value)
			rec := f.authorize(t, q)
			u, _ := url.Parse(rec.Header().Get("Location"))
			if u.Query().Get("code") != "" {
				t.Fatal("invalid authorize accepted")
			}
			if strings.Contains(rec.Header().Get("Location"), "evil.example") {
				t.Fatal("untrusted redirect")
			}
		})
	}
	code := f.code(t)
	rec := f.post(t, "/oidc/token", url.Values{"grant_type": {"authorization_code"}, "code": {code}, "redirect_uri": {"https://docs.example/callback"}, "code_verifier": {strings.Repeat("x", 64)}})
	if rec.Code == 200 {
		t.Fatal("wrong verifier accepted")
	}
}
func TestSecretAndServiceBoundaries(t *testing.T) {
	f := setup(t)
	v := tokens(t, f.post(t, "/oidc/token", url.Values{"grant_type": {"client_credentials"}, "scope": {"identity.sessions.check"}}))
	if v["id_token"] != nil || v["refresh_token"] != nil {
		t.Fatal("machine credentials produced user identity")
	}
	if rec := f.userinfo(v["access_token"].(string)); rec.Code != 401 {
		t.Fatal("service token accepted as user")
	}
	if rec := f.post(t, "/oidc/token", url.Values{"grant_type": {"client_credentials"}, "scope": {"openid"}}); rec.Code == 200 {
		t.Fatal("service token acquired user scopes")
	}
}

func TestParentLifecycleAndAbsoluteExpiry(t *testing.T) {
	f := setup(t)
	original := f.exchange(t, f.code(t))
	refresh := strings.Repeat("b", 64)
	expiry := time.Now().Add(72 * time.Hour)
	if e := f.db.Model(&f.parent).Updates(map[string]any{"expires_at": time.Now().Add(-time.Minute), "refresh_token_hash": refresh, "refresh_expires_at": expiry, "refresh_absolute_expires_at": expiry}).Error; e != nil {
		t.Fatal(e)
	}
	next := tokens(t, f.post(t, "/oidc/token", url.Values{"grant_type": {"refresh_token"}, "refresh_token": {original["refresh_token"].(string)}}))
	if rec := f.userinfo(next["access_token"].(string)); rec.Code != 200 {
		t.Fatal("native access expiry revoked valid parent")
	}
	var records []store.OIDCRecord
	f.db.Where("kind = ?", "refresh").Find(&records)
	for _, record := range records {
		var r struct {
			Session *Session `json:"session"`
		}
		if e := json.Unmarshal([]byte(record.Payload), &r); e != nil {
			t.Fatal(e)
		}
		if r.Session.GetExpiresAt("refresh_token").After(r.Session.AbsoluteExpiry) {
			t.Fatal("refresh extended absolute expiry")
		}
	}
	if e := f.db.Delete(&f.parent).Error; e != nil {
		t.Fatal(e)
	}
	if r := f.userinfo(next["access_token"].(string)); r.Code != 401 {
		t.Fatal("deleted parent retained userinfo")
	}
	if r := f.post(t, "/oidc/token", url.Values{"grant_type": {"refresh_token"}, "refresh_token": {next["refresh_token"].(string)}}); r.Code == 200 {
		t.Fatal("deleted parent refreshed")
	}
}
func TestSessionChecksRespectClientScope(t *testing.T) {
	f := setup(t)
	_ = f.exchange(t, f.code(t))
	machine := tokens(t, f.post(t, "/oidc/token", url.Values{"grant_type": {"client_credentials"}, "scope": {"identity.sessions.check"}}))["access_token"].(string)
	for _, valid := range []bool{true, false} {
		sid := f.s.SID("magicdoc", f.parent.ID)
		if !valid {
			sid = "another-client-sid"
		}
		body := fmt.Sprintf(`{"sessions":[{"subject":%q,"sid":%q}]}`, f.user.ID, sid)
		r := httptest.NewRequest("POST", "https://chat.example/integrations/v1/sessions/check", strings.NewReader(body))
		r.Header.Set("Authorization", "Bearer "+machine)
		rec := httptest.NewRecorder()
		f.s.SessionsCheck(rec, r)
		if rec.Code != 200 || !strings.Contains(rec.Body.String(), fmt.Sprintf(`"active":%t`, valid)) {
			t.Fatalf("check: %d %s", rec.Code, rec.Body.String())
		}
	}
	f.s.Config.Clients[0].ServiceScopes = nil
	if _, e := f.s.Authenticate(context.Background(), machine, "identity.sessions.check", false); e == nil {
		t.Fatal("removed approval still active")
	}
}

func TestNativeBootstrapIsSingleTransactionOnly(t *testing.T) {
	f := setup(t)
	q := authorizeQuery()
	body, _ := json.Marshal(BootstrapRequest{AuthorizeURL: f.s.Config.Issuer + "/oidc/authorize?" + q.Encode(), ViewTransaction: "view-a"})
	r := httptest.NewRequest("POST", "https://chat.example/api/client/auth/oidc-bootstrap", strings.NewReader(string(body)))
	rec := httptest.NewRecorder()
	f.s.Bootstrap(rec, r, f.parent.ID)
	v := tokens(t, rec)
	code := v["code"].(string)
	consume := func(code, view string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", "https://chat.example/oidc/native-session", strings.NewReader(url.Values{"code": {code}, "view_transaction": {view}}.Encode()))
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		rec := httptest.NewRecorder()
		f.s.Atomic(f.s.NativeSession)(rec, r)
		return rec
	}
	if r := consume(code, "other-view"); r.Code == 303 {
		t.Fatal("wrong view accepted")
	}
	rec = consume(code, "view-a")
	if rec.Code != 303 {
		t.Fatalf("consume %d %s", rec.Code, rec.Body.String())
	}
	cookies := rec.Result().Cookies()
	if len(cookies) != 1 || cookies[0].Name != nativeCookie || !cookies[0].Secure || !cookies[0].HttpOnly {
		t.Fatal("unsafe bootstrap cookie")
	}
	if r := consume(code, "view-a"); r.Code == 303 {
		t.Fatal("bootstrap replay accepted")
	}
	wrong := authorizeQuery()
	wrong.Set("state", "other-transaction-state")
	navigate := func(q url.Values) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", f.s.Config.Issuer+"/oidc/authorize?"+q.Encode(), nil)
		r.AddCookie(cookies[0])
		rec := httptest.NewRecorder()
		f.s.Atomic(func(w http.ResponseWriter, r *http.Request) { f.s.Authorize(w, r, "") })(rec, r)
		return rec
	}
	bad := navigate(wrong)
	target, _ := url.Parse(bad.Header().Get("Location"))
	if target.Query().Get("code") != "" {
		t.Fatal("cookie authorized another transaction")
	}
	good := navigate(q)
	target, _ = url.Parse(good.Header().Get("Location"))
	if target.Query().Get("code") == "" {
		t.Fatalf("native authorize %d %s %s", good.Code, good.Body.String(), good.Header().Get("Location"))
	}
	again := navigate(q)
	target, _ = url.Parse(again.Header().Get("Location"))
	if target.Query().Get("code") != "" {
		t.Fatal("cookie replay authorized")
	}
	// The native cookie is not a user_session and has no API token counterpart.
	var count int64
	f.db.Model(&store.UserSession{}).Count(&count)
	if count != 1 {
		t.Fatal("bootstrap minted a general account session")
	}
}
func TestLoginResumeCookieAndFreshAuthentication(t *testing.T) {
	f := setup(t)
	q := authorizeQuery()
	q.Set("prompt", "login")
	rec := f.authorize(t, q)
	if rec.Code != 303 || !strings.HasPrefix(rec.Header().Get("Location"), "/login?") {
		t.Fatalf("login redirect: %d %s", rec.Code, rec.Body.String())
	}
	loginURL, _ := url.Parse(rec.Header().Get("Location"))
	resume := loginURL.Query().Get("oidc_return")
	ck := rec.Result().Cookies()[0]
	call := func(withCookie bool) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", f.s.Config.Issuer+resume, nil)
		if withCookie {
			r.AddCookie(ck)
		}
		rec := httptest.NewRecorder()
		f.s.Atomic(func(w http.ResponseWriter, r *http.Request) { f.s.Resume(w, r, f.parent.ID) })(rec, r)
		return rec
	}
	if r := call(false); r.Code == 303 {
		t.Fatal("login resumed without transaction cookie")
	}
	if r := call(true); r.Code != 401 {
		t.Fatalf("old authentication satisfied prompt=login: %d %s", r.Code, r.Body.String())
	}
	if e := f.db.Model(&f.parent).Update("created_at", time.Now()).Error; e != nil {
		t.Fatal(e)
	}
	rec = call(true)
	target, _ := url.Parse(rec.Header().Get("Location"))
	if target.Query().Get("code") == "" {
		t.Fatalf("fresh login failed: %d %s %s", rec.Code, rec.Body.String(), rec.Header().Get("Location"))
	}
	if r := call(true); r.Code == 303 {
		t.Fatal("login resume replay")
	}
}
func TestRPLogoutRequiresConfirmationAndRevokesOnlyParent(t *testing.T) {
	for _, scheme := range []string{"https", "http"} {
		t.Run(scheme, func(t *testing.T) {
			f := setup(t)
			f.s.Config.Clients[0].PostLogoutRedirectURIs = []string{scheme + "://docs.example/bye"}
			v := f.exchange(t, f.code(t))
			q := url.Values{"id_token_hint": {v["id_token"].(string)}, "post_logout_redirect_uri": {scheme + "://docs.example/bye"}, "state": {"logout-state"}}
			r := httptest.NewRequest("GET", f.s.Config.Issuer+"/oidc/logout?"+q.Encode(), nil)
			rec := httptest.NewRecorder()
			f.s.Atomic(func(w http.ResponseWriter, r *http.Request) { f.s.Logout(w, r, f.parent.ID) })(rec, r)
			if rec.Code != 200 || !strings.Contains(rec.Body.String(), "确认退出") {
				t.Fatalf("confirmation %d %s", rec.Code, rec.Body.String())
			}
			var count int64
			f.db.Model(&store.UserSession{}).Count(&count)
			if count != 1 {
				t.Fatal("GET logged out without confirmation")
			}
			ck := rec.Result().Cookies()[0]
			q.Set("csrf", ck.Value)
			post := func(origin string) *httptest.ResponseRecorder {
				r := httptest.NewRequest("POST", f.s.Config.Issuer+"/oidc/logout", strings.NewReader(q.Encode()))
				r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
				r.Header.Set("Origin", origin)
				r.AddCookie(ck)
				rec := httptest.NewRecorder()
				f.s.Atomic(func(w http.ResponseWriter, r *http.Request) { f.s.Logout(w, r, f.parent.ID) })(rec, r)
				return rec
			}
			for _, origin := range []string{"https://evil.example", "null", ""} {
				if rec := post(origin); rec.Code != 403 {
					t.Fatalf("logout accepted untrusted origin %q", origin)
				}
			}
			q.Set("state", "tampered-state")
			if rec := post(f.s.Config.Issuer); rec.Code != 403 {
				t.Fatal("logout accepted tampered confirmation state")
			}
			q.Set("state", "logout-state")
			rec = post(f.s.Config.Issuer)
			if rec.Code != 303 || rec.Header().Get("Location") != scheme+"://docs.example/bye?state=logout-state" {
				t.Fatalf("logout %d %s", rec.Code, rec.Body.String())
			}
			if rec := f.userinfo(v["access_token"].(string)); rec.Code != 401 {
				t.Fatal("logout retained access")
			}
		})
	}
}
func TestBackchannelLogoutRetriesAndSigns(t *testing.T) {
	for _, scheme := range []string{"https", "http"} {
		t.Run(scheme, func(t *testing.T) {
			f := setup(t)
			calls := 0
			newServer := httptest.NewTLSServer
			if scheme == "http" {
				newServer = httptest.NewServer
			}
			endpoint := newServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				_ = r.ParseForm()
				token := r.PostForm.Get("logout_token")
				claims := jwtv5.MapClaims{}
				_, e := jwtv5.ParseWithClaims(token, claims, func(t *jwtv5.Token) (any, error) { return f.s.Config.SigningKeys[0].Public().Key, nil }, jwtv5.WithValidMethods([]string{"RS256"}), jwtv5.WithIssuer(f.s.Config.Issuer), jwtv5.WithAudience("magicdoc"))
				if e != nil {
					t.Errorf("logout token: %v", e)
				}
				if claims["sid"] != f.s.SID("magicdoc", f.parent.ID) || claims["nonce"] != nil || claims["events"] == nil {
					t.Error("invalid logout claims")
				}
				if calls == 1 {
					w.WriteHeader(503)
				}
			}))
			defer endpoint.Close()
			f.s.Config.Clients[0].BackchannelLogoutURI = endpoint.URL
			if err := f.s.Config.Validate(); err != nil {
				t.Fatal(err)
			}
			_ = f.exchange(t, f.code(t))
			_ = f.db.Delete(&f.parent).Error
			// Supply the trusted test CA without changing production TLS validation.
			if scheme == "https" {
				oldTransport := http.DefaultTransport
				http.DefaultTransport = endpoint.Client().Transport
				t.Cleanup(func() { http.DefaultTransport = oldTransport })
			}
			f.s.SweepLogout(context.Background())
			if calls != 1 {
				t.Fatalf("calls %d", calls)
			}
			f.s.SweepLogout(context.Background())
			if calls != 1 {
				t.Fatal("retry lease ignored")
			}
			f.db.Model(&store.OIDCRecord{}).Where("kind = ?", "logout-notice").Update("available_at", time.Now().Add(-time.Second))
			f.s.SweepLogout(context.Background())
			if calls != 2 {
				t.Fatal("failed notification not retried")
			}
			f.s.SweepLogout(context.Background())
			if calls != 2 {
				t.Fatal("successful notification repeated")
			}
		})
	}
}

func TestPostgresConcurrentCodeAndRefreshAcrossReplicas(t *testing.T) {
	if os.Getenv("POSTGRES_TEST_DSN") == "" {
		t.Skip("POSTGRES_TEST_DSN not configured")
	}
	f := setup(t)
	pool, _ := f.db.DB()
	pool.SetMaxOpenConns(8)
	second, e := New(f.db, f.s.Config)
	if e != nil {
		t.Fatal(e)
	}
	code := f.code(t)
	responses := make(chan *httptest.ResponseRecorder, 2)
	for _, s := range []*Service{f.s, second} {
		go func(s *Service) {
			copy := *f
			copy.s = s
			responses <- copy.post(t, "/oidc/token", url.Values{"grant_type": {"authorization_code"}, "code": {code}, "redirect_uri": {"https://docs.example/callback"}, "code_verifier": {verifier}})
		}(s)
	}
	success := 0
	for range 2 {
		if rec := <-responses; rec.Code == 200 {
			success++
		}
	}
	if success != 1 {
		t.Fatalf("concurrent code exchanges succeeded %d times", success)
	}
	initial := f.exchange(t, f.code(t))
	for _, s := range []*Service{f.s, second} {
		go func(s *Service) {
			copy := *f
			copy.s = s
			responses <- copy.post(t, "/oidc/token", url.Values{"grant_type": {"refresh_token"}, "refresh_token": {initial["refresh_token"].(string)}})
		}(s)
	}
	success = 0
	var refreshed map[string]any
	for range 2 {
		rec := <-responses
		if rec.Code == 200 {
			success++
			refreshed = tokens(t, rec)
		}
	}
	if success != 1 {
		t.Fatalf("concurrent refreshes succeeded %d times", success)
	}
	if rec := f.userinfo(refreshed["access_token"].(string)); rec.Code != 401 {
		t.Fatal("concurrent reuse did not revoke refreshed family")
	}
	// The request storage must never persist raw bearer or refresh credentials.
	var rows []store.OIDCRecord
	if e := f.db.Find(&rows).Error; e != nil {
		t.Fatal(e)
	}
	for _, row := range rows {
		for _, value := range []any{initial["access_token"], initial["refresh_token"], refreshed["access_token"], refreshed["refresh_token"]} {
			if strings.Contains(row.Payload, value.(string)) {
				t.Fatal("raw credential persisted")
			}
		}
	}
}
