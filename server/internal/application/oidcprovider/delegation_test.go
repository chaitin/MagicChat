package oidcprovider

import (
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"app/internal/application/servicedelegation"
	"app/internal/config"
	"app/internal/store"
	"github.com/go-jose/go-jose/v3"
	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
)

type delegationFixture struct {
	*fixture
	m                 *Manager
	state             ManagementState
	key               *ecdsa.PrivateKey
	jkt, targetSecret string
	cfg               servicedelegation.Config
}

func delegationSetup(t *testing.T) *delegationFixture {
	t.Helper()
	f := setup(t)
	m := NewManager(f.db, f.s.Config.Issuer)
	state := registerManaged(t, f, m)
	state, err := m.SaveClient(context.Background(), state.Version, config.OIDCClient{ID: "target", Scopes: []string{"openid"}, ServiceScopes: []string{"identity.sessions.check", "directory.memberships.check"}, RedirectURIs: []string{"https://target.example/callback"}}, true)
	if err != nil {
		t.Fatal(err)
	}
	targetSecret := state.ClientSecret
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	pub := jose.JSONWebKey{Key: &key.PublicKey}
	hash, _ := pub.Thumbprint(crypto.SHA256)
	jkt := base64.RawURLEncoding.EncodeToString(hash)
	cfg := servicedelegation.Config{Enabled: true, Senders: []servicedelegation.Sender{{ClientID: "magicdoc"}}, Resources: []servicedelegation.Resource{{ClientID: "target", Enabled: true, Scopes: []string{"target.read"}}}}

	state, err = m.SaveDelegation(context.Background(), state.Version, state.DelegationVersion, cfg, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err = m.WithProvider(context.Background(), func(s *Service, _ context.Context) error { f.s = s; return nil }); err != nil {
		t.Fatal(err)
	}
	seedSenderJWKS(t, m, "magicdoc", jkt)
	return &delegationFixture{fixture: f, m: m, state: state, key: key, jkt: jkt, targetSecret: targetSecret, cfg: cfg}
}
func seedSenderJWKS(t *testing.T, m *Manager, clientID, jkt string) {
	t.Helper()
	m.syncDelegationJWKS(context.Background(), func(_ context.Context, raw string) ([]string, error) {
		state, err := m.Get(context.Background())
		if err != nil {
			return nil, err
		}
		for _, c := range state.Clients {
			if c.ID == clientID {
				want, _ := servicedelegation.SenderJWKSURL(c)
				if raw == want {
					return []string{jkt}, nil
				}
			}
		}
		return nil, fmt.Errorf("no JWKS fixture for %s", raw)
	})
}
func (d *delegationFixture) proof(t *testing.T, path, nonce string) string {
	t.Helper()
	token := jwt.NewWithClaims(jwt.SigningMethodES256, jwt.MapClaims{"jti": uuid.NewString(), "iat": time.Now().Unix(), "htm": "POST", "htu": d.s.Config.Issuer + path, "nonce": nonce})
	token.Header["typ"] = "dpop+jwt"
	token.Header["jwk"] = jose.JSONWebKey{Key: &d.key.PublicKey}
	raw, e := token.SignedString(d.key)
	if e != nil {
		t.Fatal(e)
	}
	return raw
}
func (d *delegationFixture) request(t *testing.T, path string, form url.Values, proof string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest("POST", d.s.Config.Issuer+path, strings.NewReader(form.Encode()))
	r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	r.SetBasicAuth("magicdoc", d.clientSecret)
	r.Header.Set("DPoP", proof)
	rec := httptest.NewRecorder()
	if !d.m.DispatchDelegation(rec, r) {
		t.Fatal("not dispatched")
	}
	return rec
}
func (d *delegationFixture) attempt(t *testing.T, path string, form url.Values) *httptest.ResponseRecorder {
	t.Helper()
	rec := d.request(t, path, form, d.proof(t, path, ""))
	if rec.Code != 400 || rec.Header().Get("DPoP-Nonce") == "" {
		t.Fatalf("nonce challenge %d %s", rec.Code, rec.Body.String())
	}
	return d.request(t, path, form, d.proof(t, path, rec.Header().Get("DPoP-Nonce")))
}
func exchangeForm(access string) url.Values {
	return url.Values{"grant_type": {servicedelegation.ExchangeGrant}, "subject_token": {access}, "subject_token_type": {servicedelegation.AccessTokenType}, "audience": {"target-api"}, "scope": {"target.read"}}
}
func (d *delegationFixture) ready(t *testing.T) {
	t.Helper()
	identity, e := servicedelegation.ReplayAuthority(d.db)
	if e != nil {
		t.Fatal(e)
	}
	path := filepath.Join(t.TempDir(), "ready")
	var schema string
	if e = d.db.Raw("SELECT current_schema()").Scan(&schema).Error; e != nil {
		t.Fatal(e)
	}
	cmd := exec.Command("python3", "../../../../scripts/delegation-replay-ready.py", "--issuer", d.s.Config.Issuer, "--output", path, "--verified-deployment")
	dsn, err := url.Parse(os.Getenv("POSTGRES_TEST_DSN"))
	if err != nil {
		t.Fatal(err)
	}
	password, _ := dsn.User.Password()
	cmd.Env = append(os.Environ(), "PGHOST="+dsn.Hostname(), "PGPORT="+dsn.Port(), "PGDATABASE="+strings.TrimPrefix(dsn.Path, "/"), "PGUSER="+dsn.User.Username(), "PGPASSWORD="+password, "PGSSLMODE="+dsn.Query().Get("sslmode"), "PGOPTIONS=-c search_path="+schema)
	if output, e := cmd.CombinedOutput(); e != nil {
		t.Fatalf("readiness tool failed: %v %s", e, output)
	}
	pin, e := os.ReadFile(path)
	if e != nil || strings.TrimSpace(string(pin)) != d.s.Config.Issuer+"\n"+identity {
		t.Fatal("readiness tool/provider authority mismatch")
	}

	t.Setenv("MAGICCHAT_DELEGATION_REPLAY_READY_FILE", path)
}
func (d *delegationFixture) check(t *testing.T, token string, want bool) {
	t.Helper()
	parsed, _, _ := jwt.NewParser().ParseUnverified(token, jwt.MapClaims{})
	claims := parsed.Claims.(jwt.MapClaims)
	err := d.m.WithCheckProvider(context.Background(), func(s *Service, ctx context.Context) error {
		target, _ := s.Storage.Registration("target")
		started := time.Now().UTC()
		results, e := s.delegation(ctx).Check(ctx, target, []servicedelegation.Check{{Subject: d.user.ID, SID: claims["sid"].(string), TokenID: claims["jti"].(string)}}, started)
		if e != nil {
			return e
		}
		if results[0].Active != want {
			t.Fatalf("active %v want %v", results[0], want)
		}
		if want && (results[0].ValidUntil.After(started.Add(5*time.Second)) || results[0].Scope != "target.read" || results[0].DPoPJKT != d.jkt) {
			t.Fatalf("invalid lease %v", results[0])
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
func TestDelegationManagementSnapshotIsolation(t *testing.T) {
	d := delegationSetup(t)
	originalVersion := d.state.Version
	tokens := d.exchange(t, d.code(t))
	_ = tokens
	var origins []store.ServiceDelegationOrigin
	var targets []store.ServiceDelegationTarget
	if e := d.db.Find(&origins).Error; e != nil {
		t.Fatal(e)
	}
	d.db.Find(&targets)
	if len(origins) != 1 || len(targets) != 1 || targets[0].Scopes != "target.read" {
		t.Fatalf("missing snapshot %v %v", origins, targets)
	}
	if d.state.Version != originalVersion {
		t.Fatal("delegation modified OIDC version")
	}
	oldGeneration := targets[0].ResourceGeneration
	d.cfg.Resources[0].Scopes = append(d.cfg.Resources[0].Scopes, "target.write")
	var e error
	d.state, e = d.m.SaveDelegation(context.Background(), d.state.Version, d.state.DelegationVersion, d.cfg, nil)
	if e != nil {
		t.Fatal(e)
	}
	_, saved, e := servicedelegation.ReadSettings(d.db, "")
	if e != nil {
		t.Fatal(e)
	}
	if saved.ResourceGenerations["target"] != oldGeneration {
		t.Fatal("expansion revoked existing snapshot")
	}
	// Shrinking is irreversible for historical targets even if configuration returns.
	d.cfg.Resources[0].Scopes = []string{"target.write"}
	d.state, e = d.m.SaveDelegation(context.Background(), d.state.Version, d.state.DelegationVersion, d.cfg, nil)
	if e != nil {
		t.Fatal(e)
	}
	_, saved, _ = servicedelegation.ReadSettings(d.db, "")
	if saved.ResourceGenerations["target"] == oldGeneration {
		t.Fatal("shrink did not advance generation")
	}
	// Ordinary client metadata edits preserve credential identity; reset retires keys.
	c := d.state.Clients[0]
	instance, credential := c.InstanceID, c.CredentialGeneration
	c.Name = "renamed"
	d.state, e = d.m.SaveClient(context.Background(), d.state.Version, c, false)
	if e != nil {
		t.Fatal(e)
	}
	if d.state.Clients[0].InstanceID != instance || d.state.Clients[0].CredentialGeneration != credential {
		t.Fatal("metadata changed credential identity")
	}
	d.state, e = d.m.ResetClientSecret(context.Background(), d.state.Version, c.ID)
	if e != nil {
		t.Fatal(e)
	}
	if d.state.Clients[0].InstanceID != instance || d.state.Clients[0].CredentialGeneration == credential {
		t.Fatal("reset identity incorrect")
	}
	var key store.ServiceDelegationSenderKey
	d.db.First(&key, "jkt = ?", d.jkt)
	if key.Active {
		t.Fatal("reset did not retire key")
	}
}
func TestDelegationPostgresExchangeLifecycleAndReplay(t *testing.T) {
	if os.Getenv("POSTGRES_TEST_DSN") == "" {
		t.Skip("requires PostgreSQL")
	}
	d := delegationSetup(t)
	d.ready(t)
	source := d.exchange(t, d.code(t))
	form := exchangeForm(source["access_token"].(string))
	rec := d.attempt(t, "/oidc/token", form)
	issued := tokens(t, rec)
	if issued["token_type"] != "DPoP" || issued["refresh_token"] != nil {
		t.Fatal("wrong token response")
	}
	raw := issued["access_token"].(string)
	d.check(t, raw, true)
	challenge := d.request(t, "/oidc/token", form, d.proof(t, "/oidc/token", ""))
	proof := d.proof(t, "/oidc/token", challenge.Header().Get("DPoP-Nonce"))
	first := d.request(t, "/oidc/token", form, proof)
	if first.Code != 200 {
		t.Fatalf("first proof %d %s", first.Code, first.Body.String())
	}
	second := d.request(t, "/oidc/token", form, proof)
	if second.Code != 400 {
		t.Fatal("proof replay accepted")
	}
	refreshed := tokens(t, d.post(t, "/oidc/token", url.Values{"grant_type": {"refresh_token"}, "refresh_token": {source["refresh_token"].(string)}}))
	d.check(t, raw, true)
	// Different processes/managers use the same PostgreSQL unique constraint.
	challenge = d.request(t, "/oidc/token", exchangeForm(refreshed["access_token"].(string)), d.proof(t, "/oidc/token", ""))
	proof = d.proof(t, "/oidc/token", challenge.Header().Get("DPoP-Nonce"))
	var wg sync.WaitGroup
	codes := make(chan int, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			copy := *d
			copy.m = NewManager(d.db, d.s.Config.Issuer)
			codes <- copy.request(t, "/oidc/token", exchangeForm(refreshed["access_token"].(string)), proof).Code
		}()
	}
	wg.Wait()
	close(codes)
	success := 0
	for c := range codes {
		if c == 200 {
			success++
		}
	}
	if success != 1 {
		t.Fatalf("concurrent replay successes %d", success)
	}
	revoke := url.Values{"token": {raw}, "token_type_hint": {"access_token"}}
	rec = d.attempt(t, "/oidc/revoke", revoke)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), "delegation_token") {
		t.Fatalf("revoke %d %s", rec.Code, rec.Body.String())
	}
	d.check(t, raw, false)
	another := tokens(t, d.attempt(t, "/oidc/token", exchangeForm(refreshed["access_token"].(string))))
	otherRaw := another["access_token"].(string)
	d.check(t, otherRaw, true)
	revoke.Set("delegation_audience", "target-api")
	rec = d.attempt(t, "/oidc/revoke", revoke)
	if rec.Code != 200 {
		t.Fatalf("target revoke %d %s", rec.Code, rec.Body.String())
	}
	d.check(t, otherRaw, false)
	// Original source refresh remains valid after target-only revocation.
	tokens(t, d.post(t, "/oidc/token", url.Values{"grant_type": {"refresh_token"}, "refresh_token": {refreshed["refresh_token"].(string)}}))
}
func TestDelegationBatchModeRejectsMalformedTokenIDs(t *testing.T) {
	for _, raw := range []string{`[{"subject":"a","sid":"b","token_id":null}]`, `[{"subject":"a","sid":"b","token_id":""}]`, `[{"subject":"a","sid":"b","token_id":4}]`, `[{"subject":"a","sid":"b"},{"subject":"a","sid":"b","token_id":"x"}]`} {
		var items []delegationCheckInput
		if json.Unmarshal([]byte(raw), &items) != nil {
			t.Fatal(raw)
		}
		if _, _, e := checkMode(items); e == nil {
			t.Fatal("accepted malformed batch")
		}
	}
}

func TestDelegationInstanceReapprovalAndKeyOwnership(t *testing.T) {
	d := delegationSetup(t)
	ctx := context.Background()
	prior := d.state.Clients[1]
	oldInstance := prior.InstanceID
	var e error
	d.state, e = d.m.DeleteClient(ctx, d.state.Version, "target")
	if e != nil {
		t.Fatal(e)
	}
	d.state, e = d.m.SaveClient(ctx, d.state.Version, prior, true)
	if e != nil {
		t.Fatal(e)
	}
	if d.state.Clients[1].InstanceID == oldInstance {
		t.Fatal("recreated client reused instance")
	}
	d.state, e = d.m.SaveDelegation(ctx, d.state.Version, d.state.DelegationVersion, d.cfg, nil)
	if e != nil {
		t.Fatal(e)
	}
	mismatch := false
	for _, b := range d.state.Delegation.Bindings {
		if b.ClientID == "target" {
			mismatch = b.Mismatch
			if b.Instance != oldInstance {
				t.Fatal("ordinary save rebound client")
			}
		}
	}
	if !mismatch {
		t.Fatal("mismatch missing")
	}
	d.state, e = d.m.SaveDelegation(ctx, d.state.Version, d.state.DelegationVersion, d.cfg, []string{"target"})
	if e != nil {
		t.Fatal(e)
	}
	if d.state.Delegation.Resources[0].Enabled {
		t.Fatal("reapproval enabled affected config")
	}
	if _, e = d.m.SaveDelegation(ctx, d.state.Version, d.state.DelegationVersion, d.cfg, []string{"target"}); e == nil {
		t.Fatal("reapproval accepted matching instance")
	}
	// A source's key ownership persists through deletion and recreation.
	source := d.state.Clients[0]
	d.state, e = d.m.DeleteClient(ctx, d.state.Version, source.ID)
	if e != nil {
		t.Fatal(e)
	}
	d.state, e = d.m.SaveClient(ctx, d.state.Version, source, true)
	if e != nil {
		t.Fatal(e)
	}
	if _, e = d.m.SaveDelegation(ctx, d.state.Version, d.state.DelegationVersion, d.cfg, []string{source.ID}); e != nil {
		t.Fatal(e)
	}
	seedSenderJWKS(t, d.m, source.ID, d.jkt)
	current, e := d.m.Get(ctx)
	if e != nil || current.Delegation.JWKSStatus[source.ID].ActiveKeys != 0 {
		t.Fatal("republished retired DPoP key moved to new instance")
	}
}
func TestDelegationPostgresSavepointRecovery(t *testing.T) {
	if os.Getenv("POSTGRES_TEST_DSN") == "" {
		t.Skip("requires PostgreSQL")
	}
	d := delegationSetup(t)
	pool, _ := d.db.DB()
	pool.SetMaxOpenConns(3)
	lock := d.db.Begin()
	if lock.Error != nil {
		t.Fatal(lock.Error)
	}
	defer lock.Rollback()
	if e := lock.Exec("LOCK TABLE service_delegation_origins IN ACCESS EXCLUSIVE MODE").Error; e != nil {
		t.Fatal(e)
	}
	started := time.Now()
	code := d.code(t)
	if elapsed := time.Since(started); elapsed > 3*time.Second {
		t.Fatalf("hook lock wait unbounded: %v", elapsed)
	}
	if e := lock.Rollback().Error; e != nil {
		t.Fatal(e)
	}
	source := d.exchange(t, code)
	if source["access_token"] == nil {
		t.Fatal("optional hook failed ordinary login")
	}
	var n int64
	d.db.Model(&store.ServiceDelegationOrigin{}).Count(&n)
	if n != 0 {
		t.Fatal("partial origin after rollback")
	}
	// Normal local settings are restored before returning to the outer transaction.
	var lockTimeout string
	if e := d.db.Raw("SHOW lock_timeout").Scan(&lockTimeout).Error; e != nil {
		t.Fatal(e)
	}
	if lockTimeout != "0" {
		t.Fatal("local lock budget leaked")
	}
	d.code(t)
	d.db.Model(&store.ServiceDelegationOrigin{}).Count(&n)
	if n != 1 {
		t.Fatal("fresh authorize did not establish snapshot")
	}
}
func TestDelegationPostgresConnectionLossFailsAuthorization(t *testing.T) {
	if os.Getenv("POSTGRES_TEST_DSN") == "" {
		t.Skip("requires PostgreSQL")
	}
	d := delegationSetup(t)
	if e := d.db.Exec(`CREATE FUNCTION delegation_disconnect() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_terminate_backend(pg_backend_pid()); RETURN NEW; END $$`).Error; e != nil {
		t.Fatal(e)
	}
	if e := d.db.Exec(`CREATE TRIGGER delegation_disconnect BEFORE INSERT ON service_delegation_origins FOR EACH ROW EXECUTE FUNCTION delegation_disconnect()`).Error; e != nil {
		t.Fatal(e)
	}
	rec := d.authorize(t, authorizeQuery())
	if rec.Code != 500 {
		t.Fatalf("connection loss returned authorization: %d %s", rec.Code, rec.Body.String())
	}
	var n int64
	if e := d.db.Model(&store.OIDCRecord{}).Where("kind = ?", "code").Count(&n).Error; e != nil {
		t.Fatal(e)
	}
	if n != 0 {
		t.Fatal("partial authorization survived lost connection")
	}
}
func TestDelegationPostgresSourceRevocationAndHistoricalCleanup(t *testing.T) {
	if os.Getenv("POSTGRES_TEST_DSN") == "" {
		t.Skip("requires PostgreSQL")
	}
	d := delegationSetup(t)
	d.ready(t)
	source := d.exchange(t, d.code(t))
	issued := tokens(t, d.attempt(t, "/oidc/token", exchangeForm(source["access_token"].(string))))
	raw := issued["access_token"].(string)
	d.post(t, "/oidc/revoke", url.Values{"token": {source["refresh_token"].(string)}, "token_type_hint": {"refresh_token"}})
	d.check(t, raw, false)
	// A global shutdown blocks new calls but does not prevent historical cleanup.
	d.cfg.Enabled = false
	var e error
	d.state, e = d.m.SaveDelegation(context.Background(), d.state.Version, d.state.DelegationVersion, d.cfg, nil)
	if e != nil {
		t.Fatal(e)
	}
	rec := d.attempt(t, "/oidc/revoke", url.Values{"token": {raw}, "delegation_audience": {"target-api"}})
	if rec.Code != 200 {
		t.Fatalf("historical cleanup %d %s", rec.Code, rec.Body.String())
	}
	if e = d.db.Model(&store.ServiceDelegationToken{}).Where("1=1").Update("expires_at", time.Now().Add(-time.Minute)).Error; e != nil {
		t.Fatal(e)
	}
	if e = servicedelegation.Cleanup(context.Background(), d.db); e != nil {
		t.Fatal(e)
	}
	var count int64
	d.db.Model(&store.ServiceDelegationTarget{}).Count(&count)
	if count != 1 {
		t.Fatal("target revocation deleted before origin deadline")
	}
	if e = d.db.Model(&store.ServiceDelegationOrigin{}).Where("1=1").Update("expires_at", time.Now().Add(-11*time.Minute)).Error; e != nil {
		t.Fatal(e)
	}
	if e = servicedelegation.Cleanup(context.Background(), d.db); e != nil {
		t.Fatal(e)
	}
	d.db.Model(&store.ServiceDelegationOrigin{}).Count(&count)
	if count != 0 {
		t.Fatal("expired origin not collected")
	}
	d.db.Model(&store.ServiceDelegationSenderKey{}).Count(&count)
	if count != 1 {
		t.Fatal("cleanup erased key ownership")
	}

}
func TestDelegationPostgresFailedBusinessDoesNotReturnProof(t *testing.T) {
	if os.Getenv("POSTGRES_TEST_DSN") == "" {
		t.Skip("requires PostgreSQL")
	}
	d := delegationSetup(t)
	d.ready(t)
	source := d.exchange(t, d.code(t))
	form := exchangeForm(source["access_token"].(string))
	form.Set("scope", "target.write")
	challenge := d.request(t, "/oidc/token", form, d.proof(t, "/oidc/token", ""))
	proof := d.proof(t, "/oidc/token", challenge.Header().Get("DPoP-Nonce"))
	rec := d.request(t, "/oidc/token", form, proof)
	if rec.Code != 400 || !strings.Contains(rec.Body.String(), "invalid_scope") {
		t.Fatalf("expected scope rejection %d %s", rec.Code, rec.Body.String())
	}
	rec = d.request(t, "/oidc/token", form, proof)
	if rec.Code != 400 || !strings.Contains(rec.Body.String(), "invalid_dpop_proof") {
		t.Fatal("business rollback restored proof")
	}
	// A write failure creates a persistent fault latch shared by new managers.
	if e := d.db.Exec("ALTER TABLE service_delegation_proof_replays RENAME TO delegation_replays_unavailable").Error; e != nil {
		t.Fatal(e)
	}
	form.Set("scope", "target.read")
	rec = d.attempt(t, "/oidc/token", form)
	if rec.Code != 500 {
		t.Fatalf("replay failure %d %s", rec.Code, rec.Body.String())
	}
	if e := d.db.Exec("ALTER TABLE delegation_replays_unavailable RENAME TO service_delegation_proof_replays").Error; e != nil {
		t.Fatal(e)
	}
	d.m = NewManager(d.db, d.s.Config.Issuer)
	rec = d.attempt(t, "/oidc/token", form)
	if rec.Code != 503 {
		t.Fatal("restart/connection recovery cleared fault latch")
	}
}

func TestDelegationSigningPurposeIsolationAndRotation(t *testing.T) {
	d := delegationSetup(t)
	ctx := context.Background()
	keySets := func(purpose string) jose.JSONWebKeySet {
		r := httptest.NewRequest("GET", d.s.Config.Issuer+"/oidc/jwks"+purpose, nil)
		rec := httptest.NewRecorder()
		d.s.JWKS(rec, r)
		if rec.Code != 200 {
			t.Fatalf("JWKS %d %s", rec.Code, rec.Body.String())
		}
		var keys jose.JSONWebKeySet
		if json.Unmarshal(rec.Body.Bytes(), &keys) != nil {
			t.Fatal("invalid JWKS")
		}
		return keys
	}
	original := keySets("")
	delegated := keySets("?purpose=delegation")
	if len(delegated.Keys) != 1 || delegated.Keys[0].KeyID == original.Keys[0].KeyID {
		t.Fatal("signing purpose not isolated")
	}
	state, e := d.m.RotateDelegationSigningKey(ctx, d.state.Version, d.state.DelegationVersion)
	if e != nil {
		t.Fatal(e)
	}
	if state.Version != d.state.Version {
		t.Fatal("delegation rotation changed original version")
	}
	rotated := keySets("?purpose=delegation")
	if len(rotated.Keys) != 1 || rotated.Keys[0].KeyID == delegated.Keys[0].KeyID {
		t.Fatal("rotation retained an old delegation key")
	}
	if state.Delegation.ActivationGeneration == d.state.Delegation.ActivationGeneration {
		t.Fatal("rotation did not invalidate historical delegation grants")
	}
	if keySets("").Keys[0].KeyID != original.Keys[0].KeyID {
		t.Fatal("delegation rotation rotated OIDC key")
	}
	for _, q := range []string{"?purpose=x", "?purpose=oidc&purpose=delegation", "?purpose=delegation&x=y", "?x=y"} {
		r := httptest.NewRequest("GET", d.s.Config.Issuer+"/oidc/jwks"+q, nil)
		rec := httptest.NewRecorder()
		d.s.JWKS(rec, r)
		if rec.Code != 400 {
			t.Fatal("invalid JWKS query accepted")
		}
	}
	token := jwt.NewWithClaims(jwt.SigningMethodRS256, jwt.MapClaims{"exp": time.Now().Add(time.Minute).Unix()})
	token.Header["typ"] = "at+jwt"
	token.Header["kid"] = d.s.Config.SigningKeys[0].KeyID
	raw, _ := token.SignedString(d.s.Config.SigningKeys[0].Key)
	if _, e := newSigningKeyRing(d.s.Config).Decode(ctx, raw); e == nil {
		t.Fatal("ID hint verifier accepted at+jwt")
	}
	before := state.Delegation.ActivationGeneration
	state, e = d.m.EmergencyDelegationSigningKey(ctx, state.Version, state.DelegationVersion, rotated.Keys[0].KeyID)
	if e != nil {
		t.Fatal(e)
	}
	if state.Delegation.ActivationGeneration == before {
		t.Fatal("emergency rotation did not invalidate bindings")
	}
	for _, key := range keySets("?purpose=delegation").Keys {
		if key.KeyID == rotated.Keys[0].KeyID {
			t.Fatal("compromised key still published")
		}
	}

}
func TestDelegationPostgresIntegrationChecks(t *testing.T) {
	if os.Getenv("POSTGRES_TEST_DSN") == "" {
		t.Skip("requires PostgreSQL")
	}
	d := delegationSetup(t)
	d.ready(t)
	source := d.exchange(t, d.code(t))
	issued := tokens(t, d.attempt(t, "/oidc/token", exchangeForm(source["access_token"].(string))))
	raw := issued["access_token"].(string)
	parsed, _, _ := jwt.NewParser().ParseUnverified(raw, jwt.MapClaims{})
	claims := parsed.Claims.(jwt.MapClaims)
	group := store.Conversation{ID: uuid.NewString(), Name: "delegation group", Kind: store.ConversationKindGroup, Status: store.ConversationStatusActive, CreatedByUserID: d.user.ID, PostingPolicy: store.ConversationPostingPolicyOpen, Visibility: store.ConversationVisibilityPrivate}
	if e := d.db.Create(&group).Error; e != nil {
		t.Fatal(e)
	}
	if e := d.db.Create(&store.ConversationMember{ConversationID: group.ID, MemberType: store.ConversationMemberTypeUser, MemberID: d.user.ID, Role: "member"}).Error; e != nil {
		t.Fatal(e)
	}
	request := httptest.NewRequest("POST", d.s.Config.Issuer+"/oidc/token", strings.NewReader(url.Values{"grant_type": {"client_credentials"}, "scope": {"identity.sessions.check directory.memberships.check"}}.Encode()))
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	request.SetBasicAuth("target", d.targetSecret)
	rec := httptest.NewRecorder()
	d.s.Atomic(d.s.Token)(rec, request)
	machine := tokens(t, rec)["access_token"].(string)
	call := func(path string, body any) *httptest.ResponseRecorder {
		data, _ := json.Marshal(body)
		r := httptest.NewRequest("POST", d.s.Config.Issuer+path, strings.NewReader(string(data)))
		r.Header.Set("Authorization", "Bearer "+machine)
		r.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		e := d.m.WithCheckProvider(context.Background(), func(s *Service, ctx context.Context) error {
			if path == "/integrations/v1/sessions/check" {
				s.SessionsCheck(rec, r.WithContext(ctx))
			} else {
				s.MembershipsCheck(rec, r.WithContext(ctx))
			}
			return nil
		})
		if e != nil {
			t.Fatal(e)
		}
		return rec
	}
	item := map[string]any{"subject": d.user.ID, "sid": claims["sid"], "token_id": claims["jti"]}
	rec = call("/integrations/v1/sessions/check", map[string]any{"sessions": []any{item}})
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"delegation_active":true`) {
		t.Fatalf("sessions check %d %s", rec.Code, rec.Body.String())
	}
	membership := map[string]any{"subject": d.user.ID, "sid": claims["sid"], "token_id": claims["jti"], "group_id": group.ID}
	rec = call("/integrations/v1/memberships/check", map[string]any{"checks": []any{membership}})
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"member":true`) {
		t.Fatalf("membership check %d %s", rec.Code, rec.Body.String())
	}
	// A delegation SID cannot pass ordinary parent-session checks.
	rec = call("/integrations/v1/sessions/check", map[string]any{"sessions": []any{map[string]any{"subject": d.user.ID, "sid": claims["sid"]}}})
	if rec.Code != 200 || strings.Contains(rec.Body.String(), `"active":true`) {
		t.Fatal("delegation sid accepted as parent")
	}
	// Mixed modes and null token IDs fail at HTTP decoding.
	rec = call("/integrations/v1/sessions/check", map[string]any{"sessions": []any{item, map[string]any{"subject": d.user.ID, "sid": claims["sid"]}}})
	if rec.Code != 400 {
		t.Fatal("mixed modes accepted")
	}
	item["token_id"] = nil
	rec = call("/integrations/v1/sessions/check", map[string]any{"sessions": []any{item}})
	if rec.Code != 400 {
		t.Fatal("null token id accepted")
	}
}

func TestDelegationEmptyBindingCannotGainLaterApproval(t *testing.T) {
	d := delegationSetup(t)
	d.cfg.Resources[0].Enabled = false
	var e error
	d.state, e = d.m.SaveDelegation(context.Background(), d.state.Version, d.state.DelegationVersion, d.cfg, nil)
	if e != nil {
		t.Fatal(e)
	}
	source := d.exchange(t, d.code(t))
	var count int64
	d.db.Model(&store.ServiceDelegationOrigin{}).Count(&count)
	if count != 1 {
		t.Fatal("empty binding missing")
	}
	d.db.Model(&store.ServiceDelegationTarget{}).Count(&count)
	if count != 0 {
		t.Fatal("empty binding has target")
	}
	d.cfg.Resources[0].Enabled = true
	d.state, e = d.m.SaveDelegation(context.Background(), d.state.Version, d.state.DelegationVersion, d.cfg, nil)
	if e != nil {
		t.Fatal(e)
	}
	e = d.m.WithProvider(context.Background(), func(s *Service, ctx context.Context) error {
		client, _ := s.Storage.Registration("magicdoc")
		_, err := s.delegation(ctx).Exchange(ctx, client, source["access_token"].(string), "target-api", []string{"target.read"}, d.jkt)
		return err
	})
	if e == nil {
		t.Fatal("old empty grant acquired later approval")
	}
	d.db.Model(&store.ServiceDelegationTarget{}).Count(&count)
	if count != 0 {
		t.Fatal("exchange rebuilt target snapshot")
	}
}

func TestDelegationPostgresBidirectionalExchangeAndManagement(t *testing.T) {
	if os.Getenv("POSTGRES_TEST_DSN") == "" {
		t.Skip("requires PostgreSQL")
	}
	d := delegationSetup(t)
	d.ready(t)
	pool, _ := d.db.DB()
	pool.SetMaxOpenConns(8)
	secondKey, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	jwk := jose.JSONWebKey{Key: &secondKey.PublicKey}
	hash, _ := jwk.Thumbprint(crypto.SHA256)
	secondJKT := base64.RawURLEncoding.EncodeToString(hash)
	d.cfg.Senders = append(d.cfg.Senders, servicedelegation.Sender{ClientID: "target"})
	d.cfg.Resources = append(d.cfg.Resources, servicedelegation.Resource{ClientID: "magicdoc", Enabled: true, Scopes: []string{"magicdoc.documents.read"}})
	var e error
	d.state, e = d.m.SaveDelegation(context.Background(), d.state.Version, d.state.DelegationVersion, d.cfg, nil)
	if e != nil {
		t.Fatal(e)
	}
	seedSenderJWKS(t, d.m, "target", secondJKT)
	a := d.exchange(t, d.code(t))
	q := authorizeQuery()
	q.Set("client_id", "target")
	q.Set("redirect_uri", "https://target.example/callback")
	q.Set("scope", "openid")
	response := d.authorize(t, q)
	callback, _ := url.Parse(response.Header().Get("Location"))
	code := callback.Query().Get("code")
	if code == "" {
		t.Fatalf("target authorize %s", response.Body.String())
	}
	r := httptest.NewRequest("POST", d.s.Config.Issuer+"/oidc/token", strings.NewReader(url.Values{"grant_type": {"authorization_code"}, "code": {code}, "redirect_uri": {"https://target.example/callback"}, "code_verifier": {verifier}}.Encode()))
	r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	r.SetBasicAuth("target", d.targetSecret)
	rec := httptest.NewRecorder()
	d.s.Atomic(d.s.Token)(rec, r)
	b := tokens(t, rec)
	call := func(client, secret string, key *ecdsa.PrivateKey, access, audience, scope string) *httptest.ResponseRecorder {
		copy := *d
		copy.key = key
		makeCall := func(proof string) *httptest.ResponseRecorder {
			form := exchangeForm(access)
			form.Set("audience", audience)
			form.Set("scope", scope)
			r := httptest.NewRequest("POST", d.s.Config.Issuer+"/oidc/token", strings.NewReader(form.Encode()))
			r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
			r.Header.Set("DPoP", proof)
			r.SetBasicAuth(client, secret)
			rec := httptest.NewRecorder()
			d.m.DispatchDelegation(rec, r)
			return rec
		}
		rec := makeCall(copy.proof(t, "/oidc/token", ""))
		return makeCall(copy.proof(t, "/oidc/token", rec.Header().Get("DPoP-Nonce")))
	}
	done := make(chan error, 3)
	go func() {
		rec := call("magicdoc", d.clientSecret, d.key, a["access_token"].(string), "target-api", "target.read")
		if rec.Code != 200 {
			done <- fmt.Errorf("A to B: %d %s", rec.Code, rec.Body.String())
		} else {
			done <- nil
		}
	}()
	go func() {
		rec := call("target", d.targetSecret, secondKey, b["access_token"].(string), "magicdoc-api", "magicdoc.documents.read")
		if rec.Code != 200 {
			done <- fmt.Errorf("B to A: %d %s", rec.Code, rec.Body.String())
		} else {
			done <- nil
		}
	}()
	go func() {
		_, err := NewManager(d.db, d.s.Config.Issuer).SaveDelegation(context.Background(), d.state.Version, d.state.DelegationVersion, d.cfg, nil)
		done <- err
	}()
	for i := 0; i < 3; i++ {
		if e := <-done; e != nil {
			t.Fatal(e)
		}
	}
}

func TestDelegationPostgresNewCredentialsCanRevokeExpiredHistory(t *testing.T) {
	if os.Getenv("POSTGRES_TEST_DSN") == "" {
		t.Skip("requires PostgreSQL")
	}
	d := delegationSetup(t)
	d.ready(t)
	ctx := context.Background()
	source := d.exchange(t, d.code(t))
	issued := tokens(t, d.attempt(t, "/oidc/token", exchangeForm(source["access_token"].(string))))
	raw := issued["access_token"].(string)
	token, _, _ := jwt.NewParser().ParseUnverified(raw, jwt.MapClaims{})
	claims := token.Claims.(jwt.MapClaims)
	iat := time.Now().Add(-6 * time.Minute).Truncate(time.Second)
	exp := time.Now().Add(-time.Minute).Truncate(time.Second)
	claims["iat"] = iat.Unix()
	claims["exp"] = exp.Unix()
	if e := d.db.Model(&store.ServiceDelegationToken{}).Where("jti = ?", claims["jti"]).Updates(map[string]any{"issued_at": iat, "expires_at": exp}).Error; e != nil {
		t.Fatal(e)
	}
	_, settings, e := servicedelegation.ReadSettings(d.db, "")
	if e != nil {
		t.Fatal(e)
	}
	signed := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
	signed.Header["typ"] = "at+jwt"
	signed.Header["kid"] = settings.SigningKeys[0].KeyID
	raw, e = signed.SignedString(settings.SigningKeys[0].Key)
	if e != nil {
		t.Fatal(e)
	}
	d.state, e = d.m.ResetClientSecret(ctx, d.state.Version, "magicdoc")
	if e != nil {
		t.Fatal(e)
	}
	d.clientSecret = d.state.ClientSecret
	d.key, _ = ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	pub := jose.JSONWebKey{Key: &d.key.PublicKey}
	hash, _ := pub.Thumbprint(crypto.SHA256)
	d.jkt = base64.RawURLEncoding.EncodeToString(hash)
	d.cfg.Enabled = false
	d.state, e = d.m.SaveDelegation(ctx, d.state.Version, d.state.DelegationVersion, d.cfg, nil)
	if e != nil {
		t.Fatal(e)
	}
	seedSenderJWKS(t, d.m, "magicdoc", d.jkt)
	rec := d.attempt(t, "/oidc/revoke", url.Values{"token": {raw}, "delegation_audience": {"target-api"}})
	if rec.Code != 200 {
		t.Fatalf("new credential historical revocation %d %s", rec.Code, rec.Body.String())
	}
	var target store.ServiceDelegationTarget
	if e = d.db.First(&target).Error; e != nil {
		t.Fatal(e)
	}
	if !target.Revoked {
		t.Fatal("target not revoked")
	}
}

func TestDelegationManagementReadPreservesApprovedKeys(t *testing.T) {
	d := delegationSetup(t)
	ctx := context.Background()
	// A fresh manager follows the GET path used after reloading the admin page.
	reader := NewManager(d.db, d.s.Config.Issuer)
	for _, enabled := range []bool{true, false} {
		state, err := reader.Get(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if len(state.Delegation.Senders) != 1 || state.Delegation.JWKSStatus["magicdoc"].ActiveKeys != 1 {
			t.Fatalf("management read lost approved key: %+v", state.Delegation.Senders)
		}
		for _, client := range state.Clients {
			if client.ClientSecretHash != "" || !client.SecretConfigured {
				t.Fatal("management response must hide hashes and retain credential availability")
			}
		}
		state.Delegation.Resources[0].Enabled = enabled
		if _, err = reader.SaveDelegation(ctx, state.Version, state.DelegationVersion, state.Delegation.Config, nil); err != nil {
			t.Fatalf("save configuration returned by GET: %v", err)
		}
		var key store.ServiceDelegationSenderKey
		if err = d.db.First(&key, "jkt = ?", d.jkt).Error; err != nil {
			t.Fatal(err)
		}
		if !key.Active {
			t.Fatal("management round trip retired approved key")
		}
	}
}

func TestDelegationManagementOmitsDirectionalPolicies(t *testing.T) {
	d := delegationSetup(t)
	data, err := json.Marshal(d.state.Delegation.Config)
	if err != nil || strings.Contains(string(data), "policies") {
		t.Fatal("management still exposes directional policy configuration")
	}
	var input servicedelegation.Config
	if servicedelegation.StrictJSON([]byte(`{"enabled":true,"policies":[]}`), &input) == nil {
		t.Fatal("removed policy field still accepted")
	}
}

func TestDelegationAudienceRejectsCollidingClientRegistration(t *testing.T) {
	d := delegationSetup(t)
	ctx := context.Background()
	for _, enabled := range []bool{true, false} {
		d.cfg.Resources[0].Enabled = enabled
		var err error
		d.state, err = d.m.SaveDelegation(ctx, d.state.Version, d.state.DelegationVersion, d.cfg, nil)
		if err != nil {
			t.Fatal(err)
		}
		_, err = d.m.SaveClient(ctx, d.state.Version, config.OIDCClient{ID: "target-api", Scopes: []string{"openid"}, RedirectURIs: []string{"https://other.example/callback"}}, true)
		var validation *ValidationError
		if !errors.As(err, &validation) {
			t.Fatalf("resource enabled=%v: colliding registration must fail validation, got %v", enabled, err)
		}
		state, err := d.m.Get(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if state.Version != d.state.Version || state.DelegationVersion != d.state.DelegationVersion || len(state.Clients) != 2 {
			t.Fatal("rejected registration changed persistent settings")
		}
		if _, err = d.m.SaveDelegation(ctx, state.Version, state.DelegationVersion, state.Delegation.Config, nil); err != nil {
			t.Fatalf("unchanged delegation became unsavable: %v", err)
		}
		d.state, err = d.m.Get(ctx)
		if err != nil {
			t.Fatal(err)
		}
	}
	// Registration still permits a distinct client, and saving its metadata works.
	state, err := d.m.SaveClient(ctx, d.state.Version, config.OIDCClient{ID: "other-client", Scopes: []string{"openid"}, RedirectURIs: []string{"https://other.example/callback"}}, true)
	if err != nil {
		t.Fatal(err)
	}
	client := state.Clients[2]
	client.Name = "Other"
	if _, err = d.m.SaveClient(ctx, state.Version, client, false); err != nil {
		t.Fatal(err)
	}
}

func TestDelegationMagicDocScopeIssuance(t *testing.T) {
	d := delegationSetup(t)
	ctx := context.Background()
	all := []string{}
	for _, definition := range servicedelegation.MagicDocScopeCatalog() {
		all = append(all, definition.Scope)
	}
	audience := servicedelegation.AudienceForClient(d.cfg.Resources[0].ClientID)
	d.cfg.Resources[0].Scopes = all
	var err error
	d.state, err = d.m.SaveDelegation(ctx, d.state.Version, d.state.DelegationVersion, d.cfg, nil)
	if err != nil {
		t.Fatal(err)
	}
	state, err := d.m.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	documentScopes := 0
	for _, definition := range state.Delegation.ScopeCatalog {
		if strings.HasPrefix(definition.Scope, "magicdoc.") {
			documentScopes++
		}
	}
	if documentScopes != 19 {
		t.Fatal("management API did not expose all MagicDoc scopes")
	}
	source := d.exchange(t, d.code(t))
	access := source["access_token"].(string)
	// Test the actual DPoP HTTP exchange as well when running with PostgreSQL.
	postgres := d.db.Dialector.Name() == "postgres"
	if postgres {
		d.ready(t)
		t.Setenv("MAGICCHAT_DELEGATION_CLIENT_RATE", "1000")
		t.Setenv("MAGICCHAT_DELEGATION_GRANT_RATE", "1000")
	}
	cases := [][]string{}
	for _, scope := range all {
		cases = append(cases, []string{scope})
	}
	cases = append(cases,
		[]string{"magicdoc.folders.read", "magicdoc.documents.read"},
		[]string{"magicdoc.spaces.create", "magicdoc.spaces.read"},
		[]string{"magicdoc.documents.create", "magicdoc.permissions.write"},
		[]string{"magicdoc.documents.create", "magicdoc.content.write"},
		[]string{"magicdoc.documents.create", "magicdoc.content.write", "magicdoc.permissions.write"},
	)
	checks := []servicedelegation.Check{}
	expectedScopes := map[string]string{}
	for _, requested := range cases {
		var issued map[string]any
		if postgres {
			form := exchangeForm(access)
			form.Set("audience", audience)
			form.Set("scope", strings.Join(requested, " "))
			issued = tokens(t, d.attempt(t, "/oidc/token", form))
		} else {
			err = d.m.WithProvider(ctx, func(s *Service, ctx context.Context) error {
				client, _ := s.Storage.Registration("magicdoc")
				var e error
				issued, e = s.delegation(ctx).Exchange(ctx, client, access, audience, requested, d.jkt)
				return e
			})
			if err != nil {
				t.Fatal(err)
			}
		}
		want := append([]string{}, requested...)
		slices.Sort(want)
		if issued["scope"] != strings.Join(want, " ") {
			t.Fatalf("request %v granted %v", requested, issued["scope"])
		}
		parsed, _, err := jwt.NewParser().ParseUnverified(issued["access_token"].(string), jwt.MapClaims{})
		if err != nil {
			t.Fatal(err)
		}
		claims := parsed.Claims.(jwt.MapClaims)
		if claims["scope"] != issued["scope"] || claims["aud"] != audience || claims["sub"] != d.user.ID || issued["token_type"] != "DPoP" {
			t.Fatal("MagicDoc claims lost scope or identity binding")
		}
		checks = append(checks, servicedelegation.Check{Subject: d.user.ID, SID: claims["sid"].(string), TokenID: claims["jti"].(string)})
		expectedScopes[claims["jti"].(string)] = issued["scope"].(string)
	}
	if postgres {
		err = d.m.WithCheckProvider(ctx, func(s *Service, ctx context.Context) error {
			target, _ := s.Storage.Registration("target")
			started := time.Now().UTC()
			results, err := s.delegation(ctx).Check(ctx, target, checks, started)
			if err != nil {
				return err
			}
			for _, result := range results {
				if !result.Active || !result.DelegationActive || result.Audience != audience || result.Scope != expectedScopes[result.TokenID] || result.DPoPJKT != d.jkt || result.ValidUntil.After(started.Add(5*time.Second)) {
					t.Fatalf("MagicDoc online check lost authoritative binding: %+v", result)
				}
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	// Unknown, case-mismatched, and unapproved names cannot enter a resource catalog.
	for _, scope := range []string{"magicdoc.documents.unknown", "magicdoc.documents.*", "MagicDoc.documents.read", "magicdoc.documents.Read", "invalid-scope"} {
		bad := d.cfg
		bad.Resources = append([]servicedelegation.Resource{}, d.cfg.Resources...)
		bad.Resources[0].Scopes = []string{scope}
		if _, err = d.m.SaveDelegation(ctx, d.state.Version, d.state.DelegationVersion, bad, nil); err == nil {
			t.Fatalf("unknown MagicDoc scope approved: %s", scope)
		}
	}
	// Business scopes must not become ordinary login or machine permissions.
	for _, machine := range []bool{false, true} {
		client := state.Clients[0]
		if machine {
			client.ServiceScopes = append(client.ServiceScopes, "magicdoc.documents.read")
		} else {
			client.Scopes = append(client.Scopes, "magicdoc.documents.read")
		}
		if _, err = d.m.SaveClient(ctx, state.Version, client, false); err == nil {
			t.Fatal("MagicDoc business scope accepted by ordinary OIDC client registration")
		}
	}
	// Approval shrink must reject scopes missing from the current target resource.
	d.cfg.Resources[0].Scopes = []string{"magicdoc.documents.create"}
	d.state, err = d.m.SaveDelegation(ctx, d.state.Version, d.state.DelegationVersion, d.cfg, nil)
	if err != nil {
		t.Fatal(err)
	}
	access = d.exchange(t, d.code(t))["access_token"].(string)
	err = d.m.WithProvider(ctx, func(s *Service, ctx context.Context) error {
		client, _ := s.Storage.Registration("magicdoc")
		_, e := s.delegation(ctx).Exchange(ctx, client, access, audience, []string{"magicdoc.content.write"}, d.jkt)
		return e
	})
	var protocol *servicedelegation.ProtocolError
	if !errors.As(err, &protocol) || protocol.Code != "invalid_scope" {
		t.Fatalf("unapproved MagicDoc scope accepted: %v", err)
	}
}

func TestDelegationPostgresAudienceNamespaceConcurrentCreation(t *testing.T) {
	if os.Getenv("POSTGRES_TEST_DSN") == "" {
		t.Skip("requires PostgreSQL")
	}
	d := delegationSetup(t)
	pool, _ := d.db.DB()
	pool.SetMaxOpenConns(4)
	cfg := d.cfg
	cfg.Resources = append([]servicedelegation.Resource{}, cfg.Resources...)
	// Withdraw the resource, then race re-adding it against a client using
	// its automatically derived API audience as its own OIDC ID.
	d.cfg.Resources = nil
	var err error
	d.state, err = d.m.SaveDelegation(context.Background(), d.state.Version, d.state.DelegationVersion, d.cfg, nil)
	if err != nil {
		t.Fatal(err)
	}
	start := make(chan struct{})
	results := make(chan error, 2)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	go func() {
		<-start
		_, err := NewManager(d.db, d.s.Config.Issuer).SaveDelegation(ctx, d.state.Version, d.state.DelegationVersion, cfg, nil)
		results <- err
	}()
	go func() {
		<-start
		_, err := NewManager(d.db, d.s.Config.Issuer).SaveClient(ctx, d.state.Version, config.OIDCClient{ID: "target-api", Scopes: []string{"openid"}, RedirectURIs: []string{"https://other.example/callback"}}, true)
		results <- err
	}()
	close(start)
	success := 0
	for i := 0; i < 2; i++ {
		err := <-results
		if err == nil {
			success++
			continue
		}
		var validation *ValidationError
		if !errors.Is(err, ErrConflict) && !errors.As(err, &validation) {
			t.Fatalf("unexpected concurrent namespace error: %v", err)
		}
	}
	if success != 1 {
		t.Fatalf("namespace race admitted %d conflicting operations", success)
	}
	state, err := d.m.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, client := range state.Clients {
		for _, resource := range state.Delegation.Resources {
			if client.ID == resource.Audience {
				t.Fatal("client/audience collision committed")
			}
		}
	}
	if _, err = d.m.SaveDelegation(ctx, state.Version, state.DelegationVersion, state.Delegation.Config, nil); err != nil {
		t.Fatalf("concurrent change left configuration unsavable: %v", err)
	}
}
