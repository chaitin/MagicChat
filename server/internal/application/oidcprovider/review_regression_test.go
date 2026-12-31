package oidcprovider

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v3"
	jwtv5 "github.com/golang-jwt/jwt/v5"
)

func nativeAuthorize(t *testing.T, f *fixture, q url.Values) *httptest.ResponseRecorder {
	t.Helper()
	body, _ := json.Marshal(BootstrapRequest{AuthorizeURL: f.s.Config.Issuer + "/oidc/authorize?" + q.Encode(), ViewTransaction: "review-view"})
	rec := httptest.NewRecorder()
	f.s.Bootstrap(rec, httptest.NewRequest("POST", f.s.Config.Issuer+"/api/client/auth/oidc-bootstrap", strings.NewReader(string(body))), f.parent.ID)
	code := tokens(t, rec)["code"].(string)
	r := httptest.NewRequest("POST", f.s.Config.Issuer+"/oidc/native-session", strings.NewReader(url.Values{"code": {code}, "view_transaction": {"review-view"}}.Encode()))
	r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	rec = httptest.NewRecorder()
	f.s.Atomic(f.s.NativeSession)(rec, r)
	if rec.Code != 303 {
		t.Fatalf("native-session: %d %s", rec.Code, rec.Body.String())
	}
	r = httptest.NewRequest("GET", rec.Header().Get("Location"), nil)
	for _, ck := range rec.Result().Cookies() {
		r.AddCookie(ck)
	}
	rec = httptest.NewRecorder()
	f.s.Atomic(func(w http.ResponseWriter, r *http.Request) { f.s.Authorize(w, r, "") })(rec, r)
	return rec
}
func verifyIssuedIDToken(t *testing.T, f *fixture, raw string) jwtv5.MapClaims {
	t.Helper()
	rec := httptest.NewRecorder()
	f.s.JWKS(rec, httptest.NewRequest("GET", f.s.Config.Issuer+"/oidc/jwks", nil))
	var keys jose.JSONWebKeySet
	if err := json.Unmarshal(rec.Body.Bytes(), &keys); err != nil {
		t.Fatal(err)
	}
	parsed, err := jwtv5.Parse(raw, func(token *jwtv5.Token) (any, error) {
		kid, _ := token.Header["kid"].(string)
		for _, key := range keys.Keys {
			if key.KeyID == kid {
				return key.Key, nil
			}
		}
		return nil, fmt.Errorf("unregistered signing kid %q", kid)
	}, jwtv5.WithValidMethods([]string{"RS256"}), jwtv5.WithIssuer(f.s.Config.Issuer), jwtv5.WithAudience("magicdoc"))
	if err != nil {
		t.Fatal(err)
	}
	return parsed.Claims.(jwtv5.MapClaims)
}
func TestNativeBootstrapPreservesAuthenticationAge(t *testing.T) {
	for _, tc := range []struct {
		name, prompt, maxAge string
		loginRequired        bool
	}{
		{name: "normal login"},
		{name: "explicit reauthentication", prompt: "login", loginRequired: true},
		{name: "expired authentication", maxAge: "60", loginRequired: true},
		{name: "immediate reauthentication", maxAge: "0", loginRequired: true},
		{name: "silent authentication expired", prompt: "none", maxAge: "60", loginRequired: true},
		{name: "authentication within age", maxAge: "7200"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := setup(t)
			q := authorizeQuery()
			if tc.prompt != "" {
				q.Set("prompt", tc.prompt)
			}
			if tc.maxAge != "" {
				q.Set("max_age", tc.maxAge)
			}
			rec := nativeAuthorize(t, f, q)
			target, err := url.Parse(rec.Header().Get("Location"))
			if err != nil {
				t.Fatal(err)
			}
			code := target.Query().Get("code")
			if tc.loginRequired {
				if code != "" {
					t.Fatal("native bootstrap bypassed required reauthentication")
				}
				if tc.prompt == "none" {
					if target.Query().Get("error") != "login_required" {
						t.Fatalf("expected silent login_required, got %s", target)
					}
				} else if !strings.HasPrefix(target.String(), "/login?") {
					t.Fatalf("expected reauthentication page, got %d %s %s", rec.Code, rec.Body.String(), target)
				}
				return
			}
			if code == "" {
				t.Fatalf("native authorize: %d %s %s", rec.Code, rec.Body.String(), target)
			}
			claims := verifyIssuedIDToken(t, f, f.exchange(t, code)["id_token"].(string))
			authTime, ok := claims["auth_time"].(float64)
			if !ok || int64(authTime) != f.parent.CreatedAt.Unix() {
				t.Fatalf("native bootstrap changed authentication time: %v", claims["auth_time"])
			}
		})
	}
}
func TestCodeExchangeUsesCurrentSigningKeyAfterRotation(t *testing.T) {
	f := setup(t)
	code := f.code(t)
	old := f.s.Config.SigningKeys[0]
	replacement := setup(t)
	replacement.s.Config.SigningKeys[0].KeyID = "rotated-op"
	cfg := *f.s.Config
	cfg.SigningKeys = []jose.JSONWebKey{replacement.s.Config.SigningKeys[0], old.Public()}
	rotated, err := New(f.db, &cfg)
	if err != nil {
		t.Fatal(err)
	}
	f.s = rotated
	exchanged := f.exchange(t, code)
	claims := verifyIssuedIDToken(t, f, exchanged["id_token"].(string))
	if claims["nonce"] != "unguessable-nonce-123" || claims["sub"] != f.user.ID {
		t.Fatal("code identity or nonce changed during rotation")
	}
	refreshed := tokens(t, f.post(t, "/oidc/token", url.Values{"grant_type": {"refresh_token"}, "refresh_token": {exchanged["refresh_token"].(string)}}))
	verifyIssuedIDToken(t, f, refreshed["id_token"].(string))
	if len(f.s.Config.SigningKeys) != 2 {
		t.Fatal("old public verification key lost")
	}
}

func TestFreshResumeRetainsActualAuthenticationTime(t *testing.T) {
	f := setup(t)
	q := authorizeQuery()
	q.Set("prompt", "login")
	q.Set("max_age", "0")
	rec := f.authorize(t, q)
	loginURL, _ := url.Parse(rec.Header().Get("Location"))
	resume := loginURL.Query().Get("oidc_return")
	if resume == "" {
		t.Fatal("missing login transaction")
	}
	// The user authenticated after the transaction started. Resuming several
	// seconds later must report the authentication event, not the resume time.
	authenticatedAt := time.Now().Add(-2 * time.Second)
	var txnRow struct{ Payload string }
	if err := f.db.Table("oidc_records").Where("kind = ?", "login").Take(&txnRow).Error; err != nil {
		t.Fatal(err)
	}
	var txn loginTransaction
	if err := json.Unmarshal([]byte(txnRow.Payload), &txn); err != nil {
		t.Fatal(err)
	}
	txn.StartedAt = authenticatedAt.Add(-time.Second)
	payload, _ := json.Marshal(txn)
	if err := f.db.Table("oidc_records").Where("kind = ?", "login").Update("payload", string(payload)).Error; err != nil {
		t.Fatal(err)
	}
	if err := f.db.Model(&f.parent).Update("created_at", authenticatedAt).Error; err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("GET", f.s.Config.Issuer+resume, nil)
	for _, ck := range rec.Result().Cookies() {
		r.AddCookie(ck)
	}
	rec = httptest.NewRecorder()
	f.s.Atomic(func(w http.ResponseWriter, r *http.Request) { f.s.Resume(w, r, f.parent.ID) })(rec, r)
	target, _ := url.Parse(rec.Header().Get("Location"))
	code := target.Query().Get("code")
	if code == "" {
		t.Fatalf("fresh resume %d %s %s", rec.Code, rec.Body.String(), target)
	}
	claims := verifyIssuedIDToken(t, f, f.exchange(t, code)["id_token"].(string))
	authTime, ok := claims["auth_time"].(float64)
	if !ok || int64(authTime) != authenticatedAt.Unix() {
		t.Fatalf("resume changed auth_time: %v", claims["auth_time"])
	}
}

func TestNativeCodeIsOneUseAndBoundToTheExactRPTransaction(t *testing.T) {
	f := setup(t)
	q := authorizeQuery()
	body, _ := json.Marshal(BootstrapRequest{AuthorizeURL: f.s.Config.Issuer + "/oidc/authorize?" + q.Encode(), ViewTransaction: "native-view"})
	bootstrap := httptest.NewRecorder()
	f.s.Bootstrap(bootstrap, httptest.NewRequest("POST", "/api/client/auth/oidc-bootstrap", strings.NewReader(string(body))), f.parent.ID)
	data := checkResponse(t, bootstrap, 200)
	consume := func(view string) *httptest.ResponseRecorder {
		form := url.Values{"code": {data["code"].(string)}, "view_transaction": {view}}
		request := httptest.NewRequest("POST", "/oidc/native-code", strings.NewReader(form.Encode()))
		request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		response := httptest.NewRecorder()
		f.s.Atomic(f.s.NativeCode)(response, request)
		return response
	}
	checkResponse(t, consume("wrong-view"), 400)
	response := consume("native-view")
	result := checkResponse(t, response, 200)
	if result["state"] != q.Get("state") || result["code"] == "" || response.Header().Get("Set-Cookie") != "" {
		t.Fatal("native handoff depends on cookie or lost state", response.Body.String())
	}
	checkResponse(t, consume("native-view"), 400)
	code := result["code"].(string)
	token := f.exchange(t, code)
	if token["access_token"] == "" {
		t.Fatal("native code did not complete normal OIDC+PKCE exchange")
	}
}
