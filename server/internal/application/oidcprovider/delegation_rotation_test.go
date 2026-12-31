package oidcprovider

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"errors"
	"testing"

	"app/internal/application/servicedelegation"
	"github.com/go-jose/go-jose/v3"
	"github.com/golang-jwt/jwt/v5"
)

func TestDelegationRotationRejectsStaleConfirmedState(t *testing.T) {
	d := delegationSetup(t)
	ctx := context.Background()
	state, err := d.m.RotateDelegationSigningKey(ctx, d.state.Version, d.state.DelegationVersion)
	if err != nil {
		t.Fatal(err)
	}
	access := d.exchange(t, d.code(t))["access_token"].(string)
	issue := func() error {
		return d.m.WithProvider(ctx, func(s *Service, ctx context.Context) error {
			source, _ := s.Storage.Registration("magicdoc")
			_, err := s.delegation(ctx).Exchange(ctx, source, access, "target-api", []string{"target.read"}, d.jkt)
			return err
		})
	}
	if err := issue(); err != nil {
		t.Fatal(err)
	}
	_, before, err := servicedelegation.ReadSettings(d.db, "")
	if err != nil {
		t.Fatal(err)
	}
	other := NewManager(d.db, d.s.Config.Issuer)
	if _, err := other.RotateDelegationSigningKey(ctx, d.state.Version, d.state.DelegationVersion); !errors.Is(err, ErrConflict) {
		t.Fatalf("stale rotation returned %v", err)
	}
	if _, err := other.EmergencyDelegationSigningKey(ctx, d.state.Version, d.state.DelegationVersion, before.SigningKeys[0].KeyID); !errors.Is(err, ErrConflict) {
		t.Fatalf("stale emergency rotation returned %v", err)
	}
	afterState, err := d.m.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	_, after, err := servicedelegation.ReadSettings(d.db, "")
	if err != nil || afterState.DelegationVersion != state.DelegationVersion || after.Activation != before.Activation || after.SigningKeys[0].KeyID != before.SigningKeys[0].KeyID {
		t.Fatal("stale rotation discarded current key or grants")
	}
	if err := issue(); err != nil {
		t.Fatal("stale rotation invalidated a grant established after the first rotation:", err)
	}
}

func TestDelegationPostgresConcurrentRotationHonorsConfirmedVersion(t *testing.T) {
	d := delegationSetup(t)
	if d.db.Dialector.Name() != "postgres" {
		t.Skip("PostgreSQL locking test")
	}
	pool, err := d.db.DB()
	if err != nil {
		t.Fatal(err)
	}
	pool.SetMaxOpenConns(4)
	start := make(chan struct{})
	results := make(chan error, 2)
	for i := 0; i < 2; i++ {
		manager := NewManager(d.db, d.s.Config.Issuer)
		go func() {
			<-start
			_, err := manager.RotateDelegationSigningKey(context.Background(), d.state.Version, d.state.DelegationVersion)
			results <- err
		}()
	}
	close(start)
	success, conflict := 0, 0
	for i := 0; i < 2; i++ {
		err := <-results
		if err == nil {
			success++
		} else if errors.Is(err, ErrConflict) {
			conflict++
		} else {
			t.Fatal(err)
		}
	}
	if success != 1 || conflict != 1 {
		t.Fatalf("success=%d conflict=%d", success, conflict)
	}
	state, err := d.m.Get(context.Background())
	if err != nil || state.DelegationVersion != d.state.DelegationVersion+1 {
		t.Fatal("concurrent stale confirmation changed keys twice")
	}
}

func TestDelegationRotationDropsAllHistoricalKeysAndRequiresFreshGrant(t *testing.T) {
	d := delegationSetup(t)
	ctx := context.Background()
	postgres := d.db.Dialector.Name() == "postgres"
	if postgres {
		d.ready(t)
	}
	access := d.exchange(t, d.code(t))["access_token"].(string)
	issue := func() (string, error) {
		var raw string
		err := d.m.WithProvider(ctx, func(s *Service, ctx context.Context) error {
			source, _ := s.Storage.Registration("magicdoc")
			result, err := s.delegation(ctx).Exchange(ctx, source, access, "target-api", []string{"target.read"}, d.jkt)
			if err == nil {
				raw = result["access_token"].(string)
			}
			return err
		})
		return raw, err
	}
	oldToken, err := issue()
	if err != nil {
		t.Fatal(err)
	}
	if postgres {
		d.check(t, oldToken, true)
	}
	row, cfg, err := servicedelegation.ReadSettings(d.db, "")
	if err != nil {
		t.Fatal(err)
	}
	oldPublicKey := cfg.SigningKeys[0].Public().Key
	// Model an installation which accumulated public keys before this change.
	for _, kid := range []string{"historical-one", "historical-two"} {
		key, err := rsa.GenerateKey(rand.Reader, 2048)
		if err != nil {
			t.Fatal(err)
		}
		cfg.SigningKeys = append(cfg.SigningKeys, jose.JSONWebKey{Key: &key.PublicKey, KeyID: kid, Algorithm: "RS256", Use: "sig"})
	}
	data, err := json.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if err := d.db.Model(&row).Update("payload", string(data)).Error; err != nil {
		t.Fatal(err)
	}
	state, err := d.m.RotateDelegationSigningKey(ctx, d.state.Version, d.state.DelegationVersion)
	if err != nil {
		t.Fatal(err)
	}
	_, rotated, err := servicedelegation.ReadSettings(d.db, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(rotated.SigningKeys) != 1 || rotated.SigningKeys[0].KeyID == cfg.SigningKeys[0].KeyID {
		t.Fatal("old signing keys retained")
	}
	if rotated.Activation == cfg.Activation || state.DelegationVersion <= d.state.DelegationVersion {
		t.Fatal("rotation did not advance delegation authority")
	}
	if state.Version != d.state.Version || state.SigningKeys.Keys[0].KeyID != d.state.SigningKeys.Keys[0].KeyID {
		t.Fatal("delegation rotation changed ordinary OIDC signing")
	}
	if _, err := issue(); err == nil {
		t.Fatal("old source grant issued another delegation token")
	}
	if postgres {
		d.check(t, oldToken, false)
	}
	err = d.m.WithProvider(ctx, func(s *Service, ctx context.Context) error {
		source, _ := s.Storage.Registration("magicdoc")
		if _, err := s.delegation(ctx).Identity.AuthenticateSource(ctx, access, source.ID); err != nil {
			return err
		}
		if _, err := s.delegation(ctx).Revoke(ctx, source, oldToken, ""); err == nil {
			t.Fatal("removed signing key was still trusted for historical revocation")
		}
		return nil
	})
	if err != nil {
		t.Fatal("ordinary source login was invalidated:", err)
	}
	access = d.exchange(t, d.code(t))["access_token"].(string)
	newToken, err := issue()
	if err != nil {
		t.Fatal("fresh grant cannot use the new key:", err)
	}
	if postgres {
		d.check(t, newToken, true)
	}
	if _, err := jwt.Parse(newToken, func(*jwt.Token) (any, error) { return rotated.SigningKeys[0].Public().Key, nil }, jwt.WithValidMethods([]string{"RS256"})); err != nil {
		t.Fatal(err)
	}
	if _, err := jwt.Parse(newToken, func(*jwt.Token) (any, error) { return oldPublicKey, nil }, jwt.WithValidMethods([]string{"RS256"})); err == nil {
		t.Fatal("new token accepted by retired public key")
	}
	// Rotating again neither accumulates old keys nor restores a prior grant.
	if _, err := d.m.RotateDelegationSigningKey(ctx, state.Version, state.DelegationVersion); err != nil {
		t.Fatal(err)
	}
	if _, err := issue(); err == nil {
		t.Fatal("second rotation did not invalidate the previous grant")
	}
	if postgres {
		d.check(t, newToken, false)
	}
	_, final, err := servicedelegation.ReadSettings(d.db, "")
	if err != nil || len(final.SigningKeys) != 1 {
		t.Fatal("repeated rotation retained historical keys")
	}
}
