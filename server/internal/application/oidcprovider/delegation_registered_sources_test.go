package oidcprovider

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"app/internal/application/servicedelegation"
	"app/internal/config"
	"app/internal/store"
	"github.com/google/uuid"
)

func TestDelegationRegisteredSourceCanReachEveryEnabledTarget(t *testing.T) {
	d := delegationSetup(t)
	ctx := context.Background()
	state, err := d.m.SaveClient(ctx, d.state.Version, config.OIDCClient{ID: "second-target", RedirectURIs: []string{"https://second.example/callback"}, Scopes: []string{"openid"}}, true)
	if err != nil {
		t.Fatal(err)
	}
	d.cfg.Resources = append(d.cfg.Resources, servicedelegation.Resource{ClientID: "second-target", Enabled: true, Scopes: []string{"second.read"}})
	d.state, err = d.m.SaveDelegation(ctx, state.Version, state.DelegationVersion, d.cfg, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := d.m.WithProvider(ctx, func(s *Service, _ context.Context) error { d.s = s; return nil }); err != nil {
		t.Fatal(err)
	}
	access := d.exchange(t, d.code(t))["access_token"].(string)
	issue := func(audience string, scopes []string) error {
		return d.m.WithProvider(ctx, func(s *Service, ctx context.Context) error {
			client, _ := s.Storage.Registration("magicdoc")
			_, err := s.delegation(ctx).Exchange(ctx, client, access, audience, scopes, d.jkt)
			return err
		})
	}
	for _, target := range []struct{ audience, scope string }{{"target-api", "target.read"}, {"second-target-api", "second.read"}} {
		if err := issue(target.audience, []string{target.scope}); err != nil {
			t.Fatalf("no directional policy is required for %s: %v", target.audience, err)
		}
	}
	var protocol *servicedelegation.ProtocolError
	if err := issue("second-target-api", []string{"second.write"}); !errors.As(err, &protocol) || protocol.Code != "invalid_scope" {
		t.Fatalf("target scope ceiling lost: %v", err)
	}
	// Removing a source revokes its old grants even if it is later registered again.
	d.cfg.Senders = nil
	d.state, err = d.m.SaveDelegation(ctx, d.state.Version, d.state.DelegationVersion, d.cfg, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := issue("target-api", []string{"target.read"}); err == nil {
		t.Fatal("removed source retained access")
	}
	d.cfg.Senders = []servicedelegation.Sender{{ClientID: "magicdoc"}}
	d.state, err = d.m.SaveDelegation(ctx, d.state.Version, d.state.DelegationVersion, d.cfg, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := issue("target-api", []string{"target.read"}); err == nil {
		t.Fatal("readding source restored historical grants")
	}
	access = d.exchange(t, d.code(t))["access_token"].(string)
	if err := issue("target-api", []string{"target.read"}); err != nil {
		t.Fatalf("new grant did not adopt source registration: %v", err)
	}
}

func TestDelegationAcceptsAnotherActiveUserWithoutDirectionalAllowlist(t *testing.T) {
	d := delegationSetup(t)
	other := *d.fixture
	other.user.ID = uuid.NewString()
	other.user.Email = "another-user@example.test"
	other.parent.ID = uuid.NewString()
	other.parent.UserID = other.user.ID
	other.parent.TokenHash = uuid.NewString()
	if err := d.db.Create(&other.user).Error; err != nil {
		t.Fatal(err)
	}
	if err := d.db.Create(&other.parent).Error; err != nil {
		t.Fatal(err)
	}
	access := other.exchange(t, other.code(t))["access_token"].(string)
	issue := func() error {
		return d.m.WithProvider(context.Background(), func(s *Service, ctx context.Context) error {
			client, _ := s.Storage.Registration("magicdoc")
			_, err := s.delegation(ctx).Exchange(ctx, client, access, "target-api", []string{"target.read"}, d.jkt)
			return err
		})
	}
	if err := issue(); err != nil {
		t.Fatalf("active user needed a per-direction allowlist: %v", err)
	}
	if err := d.db.Model(&other.user).Update("status", store.UserStatusDisabled).Error; err != nil {
		t.Fatal(err)
	}
	if err := issue(); err == nil {
		t.Fatal("inactive user retained delegation")
	}
}

func TestDelegationLegacyPolicyBindingsRequireApprovalAndFreshAuthorization(t *testing.T) {
	d := delegationSetup(t)
	ctx := context.Background()
	access := d.exchange(t, d.code(t))["access_token"].(string)
	row, cfg, err := servicedelegation.ReadSettings(d.db, "")
	if err != nil {
		t.Fatal(err)
	}
	// Model the old stored policy format and its unprefixed source activation.
	var payload map[string]any
	if err = json.Unmarshal([]byte(row.Payload), &payload); err != nil {
		t.Fatal(err)
	}
	payload["config"].(map[string]any)["policies"] = []any{map[string]any{"subject_policy": "allowlist", "subject_ids": []string{}, "enabled": false}}
	delete(payload, "access_model")
	data, _ := json.Marshal(payload)
	if err = d.db.Model(&row).Update("payload", string(data)).Error; err != nil {
		t.Fatal(err)
	}
	if err = d.db.Model(&store.ServiceDelegationOrigin{}).Where("source_client_id = ?", "magicdoc").Update("activation_generation", cfg.Activation).Error; err != nil {
		t.Fatal(err)
	}
	err = d.m.WithProvider(ctx, func(s *Service, ctx context.Context) error {
		client, _ := s.Storage.Registration("magicdoc")
		_, err := s.delegation(ctx).Exchange(ctx, client, access, "target-api", []string{"target.read"}, d.jkt)
		return err
	})
	if err == nil {
		t.Fatal("legacy snapshots reused after authorization model changed")
	}
	access = d.exchange(t, d.code(t))["access_token"].(string)
	err = d.m.WithProvider(ctx, func(s *Service, ctx context.Context) error {
		client, _ := s.Storage.Registration("magicdoc")
		_, err := s.delegation(ctx).Exchange(ctx, client, access, "target-api", []string{"target.read"}, d.jkt)
		return err
	})
	if err == nil {
		t.Fatal("fresh user authorization silently widened legacy administrator approval")
	}
	state, err := d.m.Get(ctx)
	if err != nil || state.Delegation.Enabled || !state.Delegation.ApprovalRequired {
		t.Fatalf("migration did not report pending administrator approval: %+v %v", state.Delegation, err)
	}
	state, err = d.m.RotateDelegationSigningKey(ctx, state.Version, state.DelegationVersion)
	if err != nil || state.Delegation.Enabled || !state.Delegation.ApprovalRequired {
		t.Fatal("key rotation approved the new access model")
	}
	if _, err := d.m.SaveDelegation(ctx, state.Version, state.DelegationVersion, d.cfg, nil); err == nil {
		t.Fatal("ordinary save implicitly confirmed migration")
	}
	state, err = d.m.SaveDelegation(ctx, state.Version, state.DelegationVersion, d.cfg, nil, true)
	if err != nil || !state.Delegation.Enabled || state.Delegation.ApprovalRequired {
		t.Fatalf("explicit administrator approval was not saved: %v", err)
	}
	issue := func() error {
		return d.m.WithProvider(ctx, func(s *Service, ctx context.Context) error {
			client, _ := s.Storage.Registration("magicdoc")
			_, err := s.delegation(ctx).Exchange(ctx, client, access, "target-api", []string{"target.read"}, d.jkt)
			return err
		})
	}
	if err := issue(); err == nil {
		t.Fatal("pre-approval grant became usable after approval")
	}
	access = d.exchange(t, d.code(t))["access_token"].(string)
	if err := issue(); err != nil {
		t.Fatalf("fresh grant remained unavailable after explicit approval: %v", err)
	}
	// Account/session expiry is still authoritative in the new model.
	if err = d.db.Model(&d.parent).Update("expires_at", time.Now().Add(-time.Minute)).Error; err != nil {
		t.Fatal(err)
	}
	err = d.m.WithProvider(ctx, func(s *Service, ctx context.Context) error {
		client, _ := s.Storage.Registration("magicdoc")
		_, err := s.delegation(ctx).Exchange(ctx, client, access, "target-api", []string{"target.read"}, d.jkt)
		return err
	})
	if err == nil {
		t.Fatal("expired parent session retained delegation")
	}
}
