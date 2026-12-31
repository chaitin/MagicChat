package oidcprovider

import (
	"encoding/json"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	jwtv5 "github.com/golang-jwt/jwt/v5"
)

func TestCrossClientRefreshCannotRevokeVictimFamily(t *testing.T) {
	f := setup(t)
	initial := f.exchange(t, f.code(t))
	next := tokens(t, f.post(t, "/oidc/token", url.Values{"grant_type": {"refresh_token"}, "refresh_token": {initial["refresh_token"].(string)}}))
	other := f.s.Config.Clients[0]
	other.ID = "other"
	f.s.Config.Clients = append(f.s.Config.Clients, other)
	v := url.Values{"grant_type": {"refresh_token"}, "refresh_token": {initial["refresh_token"].(string)}}
	r := httptest.NewRequest("POST", f.s.Config.Issuer+"/oidc/token", strings.NewReader(v.Encode()))
	r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	r.SetBasicAuth("other", f.clientSecret)
	rec := httptest.NewRecorder()
	f.s.Atomic(f.s.Token)(rec, r)
	if rec.Code == 200 {
		t.Fatal("another client used refresh token")
	}
	if rec := f.userinfo(next["access_token"].(string)); rec.Code != 200 {
		t.Fatal("cross-client replay revoked victim family")
	}
}
func TestRevokeRefreshAndScopeRemoval(t *testing.T) {
	f := setup(t)
	v := f.exchange(t, f.code(t))
	rec := f.post(t, "/oidc/revoke", url.Values{"token": {v["refresh_token"].(string)}, "token_type_hint": {"refresh_token"}})
	if rec.Code != 200 {
		t.Fatalf("revoke %d %s", rec.Code, rec.Body.String())
	}
	if rec := f.userinfo(v["access_token"].(string)); rec.Code != 401 {
		t.Fatal("revoke retained related access token")
	}
	v = f.exchange(t, f.code(t))
	f.s.Config.Clients[0].Scopes = []string{"openid"}
	if rec := f.userinfo(v["access_token"].(string)); rec.Code != 401 {
		t.Fatal("scope removal retained access")
	}
}
func TestSigningRotationKeepsOldVerificationKeys(t *testing.T) {
	f := setup(t)
	v := f.exchange(t, f.code(t))
	old := f.s.Config.SigningKeys[0]
	newFixture := setup(t)
	newFixture.s.Config.SigningKeys[0].KeyID = "op-2"
	f.s.Config.SigningKeys = append(newFixture.s.Config.SigningKeys, old.Public())
	newer, e := New(f.db, f.s.Config)
	if e != nil {
		t.Fatal(e)
	}
	f.s = newer
	v = tokens(t, f.post(t, "/oidc/token", url.Values{"grant_type": {"refresh_token"}, "refresh_token": {v["refresh_token"].(string)}}))
	parsed, e := jwtv5.Parse(v["id_token"].(string), func(t *jwtv5.Token) (any, error) { return newFixture.s.Config.SigningKeys[0].Public().Key, nil }, jwtv5.WithValidMethods([]string{"RS256"}))
	if e != nil {
		t.Fatal(e)
	}
	if parsed.Header["kid"] != newFixture.s.Config.SigningKeys[0].KeyID {
		t.Fatal("refreshed token retained old kid")
	}
	rec := httptest.NewRecorder()
	f.s.JWKS(rec, httptest.NewRequest("GET", f.s.Config.Issuer+"/oidc/jwks", nil))
	var body struct {
		Keys []json.RawMessage `json:"keys"`
	}
	if e := json.Unmarshal(rec.Body.Bytes(), &body); e != nil {
		t.Fatal(e)
	}
	if len(body.Keys) != 2 || strings.Contains(rec.Body.String(), `"d":`) {
		t.Fatal("rotation published incorrect keys")
	}
}

func TestApprovalWithdrawalPersistsAcrossReregistration(t *testing.T) {
	f := setup(t)
	v := f.exchange(t, f.code(t))
	clients := f.s.Config.Clients
	f.s.Config.Clients = nil
	revoked, e := New(f.db, f.s.Config)
	if e != nil {
		t.Fatal(e)
	}
	f.s = revoked
	f.s.Config.Clients = clients
	renewed, e := New(f.db, f.s.Config)
	if e != nil {
		t.Fatal(e)
	}
	f.s = renewed
	if rec := f.userinfo(v["access_token"].(string)); rec.Code != 401 {
		t.Fatal("re-registration resurrected withdrawn access")
	}
	if rec := f.post(t, "/oidc/token", url.Values{"grant_type": {"refresh_token"}, "refresh_token": {v["refresh_token"].(string)}}); rec.Code == 200 {
		t.Fatal("re-registration resurrected refresh family")
	}
}
