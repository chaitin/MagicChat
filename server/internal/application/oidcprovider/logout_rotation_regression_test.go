package oidcprovider

import (
	"context"
	"encoding/json"
	"net/url"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"app/internal/auth"
	"app/internal/store"

	jwtv5 "github.com/golang-jwt/jwt/v5"
	"gorm.io/gorm"
)

func TestAuthorizeHintAfterSigningRotation(t *testing.T) {
	f := setup(t)
	hint := f.exchange(t, f.code(t))["id_token"].(string)
	check := func(raw string, wantCode bool) {
		t.Helper()
		q := authorizeQuery()
		q.Set("id_token_hint", raw)
		rec := f.authorize(t, q)
		location, _ := url.Parse(rec.Header().Get("Location"))
		if got := location.Query().Get("code") != ""; got != wantCode {
			t.Fatalf("hint authorize code=%v want %v: %d %s %s", got, wantCode, rec.Code, rec.Body.String(), location)
		}
		if wantCode {
			verifyIssuedIDToken(t, f, f.exchange(t, location.Query().Get("code"))["id_token"].(string))
		}
	}
	check(hint, true)
	old := f.s.Config.SigningKeys[0]
	replacement := setup(t)
	replacement.s.Config.SigningKeys[0].KeyID = "hint-rotation"
	cfg := *f.s.Config
	cfg.SigningKeys = append(replacement.s.Config.SigningKeys, old.Public())
	rotated, err := New(f.db, &cfg)
	if err != nil {
		t.Fatal(err)
	}
	f.s = rotated
	check(hint, true)
	signedHint := func(sub, kid string, expiry time.Time, key any) string {
		t.Helper()
		token := jwtv5.NewWithClaims(jwtv5.SigningMethodRS256, jwtv5.MapClaims{"iss": cfg.Issuer, "aud": "magicdoc", "sub": sub, "iat": time.Now().Add(-time.Hour).Unix(), "exp": expiry.Unix()})
		token.Header["kid"] = kid
		raw, err := token.SignedString(key)
		if err != nil {
			t.Fatal(err)
		}
		return raw
	}
	// OIDC permits an expired hint, while its signature and subject still matter.
	check(signedHint(f.user.ID, old.KeyID, time.Now().Add(-time.Minute), old.Key), true)
	check(signedHint("another-subject", old.KeyID, time.Now().Add(time.Minute), old.Key), false)
	check(signedHint(f.user.ID, "unregistered", time.Now().Add(time.Minute), old.Key), false)
	check(signedHint(f.user.ID, old.KeyID, time.Now().Add(-time.Minute), replacement.s.Config.SigningKeys[0].Key), false)
	unsupported := jwtv5.NewWithClaims(jwtv5.SigningMethodRS512, jwtv5.MapClaims{"iss": cfg.Issuer, "aud": "magicdoc", "sub": f.user.ID, "exp": time.Now().Add(time.Minute).Unix()})
	unsupported.Header["kid"] = old.KeyID
	raw, err := unsupported.SignedString(old.Key)
	if err != nil {
		t.Fatal(err)
	}
	check(raw, false)
	cfg.SigningKeys = cfg.SigningKeys[:1]
	removed, err := New(f.db, &cfg)
	if err != nil {
		t.Fatal(err)
	}
	f.s = removed
	check(hint, false)

}

func TestUserinfoResolvesProfilePictures(t *testing.T) {
	f := setup(t)
	access := f.exchange(t, f.code(t))["access_token"].(string)
	for _, tc := range []struct{ avatar, want string }{
		{"/assets/avatars/builtin/07.webp", f.s.Config.Issuer + "/assets/avatars/builtin/07.webp"},
		{"assets/avatars/builtin/08.webp", f.s.Config.Issuer + "/assets/avatars/builtin/08.webp"},
		{"https://assets.example/avatar.webp?version=2", "https://assets.example/avatar.webp?version=2"},
	} {
		t.Run(tc.avatar, func(t *testing.T) {
			if err := f.db.Model(&f.user).Update("avatar", tc.avatar).Error; err != nil {
				t.Fatal(err)
			}
			rec := f.userinfo(access)
			if rec.Code != 200 {
				t.Fatalf("userinfo %d: %s", rec.Code, rec.Body.String())
			}
			var body map[string]any
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if body["picture"] != tc.want {
				t.Fatalf("picture=%v want %s", body["picture"], tc.want)
			}
		})
	}
	q := authorizeQuery()
	q.Set("scope", "openid")
	rec := f.authorize(t, q)
	location, _ := url.Parse(rec.Header().Get("Location"))
	onlyIdentity := f.exchange(t, location.Query().Get("code"))["access_token"].(string)
	rec = f.userinfo(onlyIdentity)
	var profile map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &profile); err != nil {
		t.Fatal(err)
	}
	if _, ok := profile["picture"]; ok {
		t.Fatal("picture exposed without profile scope")
	}
}

func TestLogoutSweepReloadsRegistrationSnapshot(t *testing.T) {
	f := setup(t)
	manager := NewManager(f.db, f.s.Config.Issuer)
	worker := NewManager(f.db, f.s.Config.Issuer)
	state := registerManaged(t, f, manager)
	// Prime the worker before a new client's registration or a re-enable changes
	// its snapshot. The next sweep must read the configuration under its lock.
	if err := worker.WithProvider(context.Background(), func(*Service, context.Context) error { return nil }); err != nil {
		t.Fatal(err)
	}
	client := state.Clients[0]
	client.ID = "new-docs"
	state, err := manager.SaveClient(context.Background(), state.Version, client, true)
	if err != nil {
		t.Fatal(err)
	}
	var sid string
	err = manager.WithProvider(context.Background(), func(s *Service, ctx context.Context) error {
		var err error
		sid, err = s.RegisterParent(ctx, client.ID, f.parent.ID, f.user.ID)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := worker.SweepLogout(context.Background()); err != nil {
		t.Fatal(err)
	}
	assertActive := func() {
		t.Helper()
		var parent store.OIDCRecord
		if err := f.db.Where("kind = ? AND client_id = ? AND active = ?", "parent", client.ID, true).First(&parent).Error; err != nil {
			t.Fatal("valid parent registration deactivated", err)
		}
		var jobs int64
		if err := f.db.Model(&store.OIDCRecord{}).Where("kind = ? AND client_id = ?", "logout-notice", client.ID).Count(&jobs).Error; err != nil {
			t.Fatal(err)
		}
		if jobs != 0 {
			t.Fatal("valid new login queued logout")
		}
	}
	assertActive()
	client.Disabled = true
	state, err = manager.SaveClient(context.Background(), state.Version, client, false)
	if err != nil {
		t.Fatal(err)
	}
	if err := worker.WithProvider(context.Background(), func(*Service, context.Context) error { return nil }); err != nil {
		t.Fatal(err)
	}
	client.Disabled = false
	state, err = manager.SaveClient(context.Background(), state.Version, client, false)
	if err != nil {
		t.Fatal(err)
	}
	var current *Service
	err = manager.WithProvider(context.Background(), func(s *Service, ctx context.Context) error {
		current = s
		var err error
		sid, err = s.RegisterParent(ctx, client.ID, f.parent.ID, f.user.ID)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	// The old sid's legitimate queued logout is separate from the new generation.
	var parent store.OIDCRecord
	if err := worker.SweepLogout(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := f.db.Where("kind = ? AND key = ? AND active = ?", "parent", auth.HashSessionToken(sid), true).First(&parent).Error; err != nil {
		t.Fatal(err)
	}
	var jobs int64
	if err := f.db.Model(&store.OIDCRecord{}).Where("kind = ? AND key = ?", "logout-notice", auth.HashSessionToken(sid)).Count(&jobs).Error; err != nil || jobs != 0 {
		t.Fatalf("new sid received logout, jobs=%d err=%v", jobs, err)
	}
	if !strings.Contains(parent.Payload, sid) || current.SID(client.ID, f.parent.ID) != sid {
		t.Fatal("unexpected parent binding")
	}
	// A real parent revocation still deactivates the new registration.
	if err := f.db.Delete(&f.parent).Error; err != nil {
		t.Fatal(err)
	}
	if err := worker.SweepLogout(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := f.db.Where("kind = ? AND key = ?", "parent", auth.HashSessionToken(sid)).First(&parent).Error; err != nil {
		t.Fatal(err)
	}
	if parent.Active {
		t.Fatal("revoked parent retained registration")
	}
}

func TestPostgresLogoutSweepSerializesConfigurationChanges(t *testing.T) {
	if os.Getenv("POSTGRES_TEST_DSN") == "" {
		t.Skip("POSTGRES_TEST_DSN not configured")
	}
	f := setup(t)
	pool, _ := f.db.DB()
	pool.SetMaxOpenConns(8)
	manager := NewManager(f.db, f.s.Config.Issuer)
	worker := NewManager(f.db, f.s.Config.Issuer)
	state := registerManaged(t, f, manager)
	type sweepContextKey struct{}
	entered, release := make(chan struct{}), make(chan struct{})
	var once sync.Once
	unblock := func() { once.Do(func() { close(release) }) }
	defer unblock()
	var paused atomic.Bool
	callbackName := "test:pause_logout_config_snapshot"
	if err := f.db.Callback().Query().After("gorm:query").Register(callbackName, func(tx *gorm.DB) {
		if tx.Statement.Table == "oidc_settings" && tx.Statement.Context.Value(sweepContextKey{}) == true && paused.CompareAndSwap(false, true) {
			close(entered)
			<-release
		}
	}); err != nil {
		t.Fatal(err)
	}
	defer f.db.Callback().Query().Remove(callbackName)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	sweepDone := make(chan error, 1)
	go func() { sweepDone <- worker.SweepLogout(context.WithValue(ctx, sweepContextKey{}, true)) }()
	select {
	case <-entered:
	case <-ctx.Done():
		t.Fatal("sweep did not read configuration")
	}
	client := state.Clients[0]
	client.ID = "concurrent-docs"
	writeDone := make(chan error, 1)
	go func() { _, err := manager.SaveClient(ctx, state.Version, client, true); writeDone <- err }()
	select {
	case err := <-writeDone:
		unblock()
		<-sweepDone
		t.Fatalf("configuration changed while sweep held its snapshot: %v", err)
	case <-time.After(100 * time.Millisecond):
	}
	unblock()
	if err := <-sweepDone; err != nil {
		t.Fatal(err)
	}
	if err := <-writeDone; err != nil {
		t.Fatal(err)
	}
	var sid string
	err := manager.WithProvider(ctx, func(s *Service, ctx context.Context) error {
		var err error
		sid, err = s.RegisterParent(ctx, client.ID, f.parent.ID, f.user.ID)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := worker.SweepLogout(ctx); err != nil {
		t.Fatal(err)
	}
	var parent store.OIDCRecord
	if err := f.db.Where("kind = ? AND key = ? AND active = ?", "parent", auth.HashSessionToken(sid), true).First(&parent).Error; err != nil {
		t.Fatal("new login invalidated after sweep configuration race", err)
	}
	var jobs int64
	if err := f.db.Model(&store.OIDCRecord{}).Where("kind = ? AND key = ?", "logout-notice", auth.HashSessionToken(sid)).Count(&jobs).Error; err != nil || jobs != 0 {
		t.Fatalf("valid new login queued logout, count=%d err=%v", jobs, err)
	}
}
