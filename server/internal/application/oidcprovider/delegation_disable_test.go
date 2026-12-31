package oidcprovider

import (
	"context"
	"errors"
	"reflect"
	"testing"

	"app/internal/application/servicedelegation"
	"app/internal/config"
	"app/internal/store"
	"github.com/google/uuid"
)

func TestDelegationDisableAfterLifecycleChange(t *testing.T) {
	for _, change := range []string{"disabled_user", "reset_source_secret", "both"} {
		t.Run(change, func(t *testing.T) {
			d := delegationSetup(t)
			ctx := context.Background()
			// Preserve a real source snapshot; shutting down must invalidate it without
			// deleting the target snapshot or key ownership history.
			d.exchange(t, d.code(t))
			if change == "disabled_user" || change == "both" {
				if err := d.db.Model(&store.User{}).Where("id = ?", d.user.ID).Update("status", store.UserStatusDisabled).Error; err != nil {
					t.Fatal(err)
				}
			}
			if change == "reset_source_secret" || change == "both" {
				if _, err := d.m.ResetClientSecret(ctx, d.state.Version, "magicdoc"); err != nil {
					t.Fatal(err)
				}
			}
			current, err := d.m.Get(ctx)
			if err != nil {
				t.Fatal(err)
			}
			if !current.Delegation.Enabled {
				t.Fatal("fixture unexpectedly shut down before admin save")
			}
			beforeRow, before, err := servicedelegation.ReadSettings(d.db, "")
			if err != nil {
				t.Fatal(err)
			}
			input := current.Delegation.Config
			input.Enabled = false
			// Disabling still uses both versions and must not accept stale changes.
			if _, err = d.m.SaveDelegation(ctx, current.Version, current.DelegationVersion-1, input, nil); !errors.Is(err, ErrConflict) {
				t.Fatalf("stale shutdown must conflict: %v", err)
			}
			result, err := d.m.SaveDelegation(ctx, current.Version, current.DelegationVersion, input, nil)
			if err != nil {
				t.Fatalf("shutdown blocked by %s: %v", change, err)
			}
			if result.Delegation.Enabled || result.Version != current.Version || result.DelegationVersion != current.DelegationVersion+1 {
				t.Fatal("shutdown did not persist with independent versions")
			}
			afterRow, after, err := servicedelegation.ReadSettings(d.db, "")
			if err != nil {
				t.Fatal(err)
			}
			if afterRow.Version != beforeRow.Version+1 || after.Activation == before.Activation {
				t.Fatal("shutdown did not advance activation and management versions")
			}
			if !reflect.DeepEqual(after.Config.Resources, before.Config.Resources) || !reflect.DeepEqual(after.Instances, before.Instances) || !reflect.DeepEqual(after.ResourceGenerations, before.ResourceGenerations) || !reflect.DeepEqual(after.SenderGenerations, before.SenderGenerations) {
				t.Fatal("shutdown changed retained resources, instance bindings or generations")
			}
			if !after.Config.Resources[0].Enabled {
				t.Fatal("shutdown must preserve per-resource settings")
			}
			var count int64
			for _, model := range []any{&store.ServiceDelegationOrigin{}, &store.ServiceDelegationTarget{}, &store.ServiceDelegationSenderKey{}} {
				if err = d.db.Model(model).Count(&count).Error; err != nil {
					t.Fatal(err)
				}
				if count != 1 {
					t.Fatalf("shutdown removed retained %T history", model)
				}
			}
			var key store.ServiceDelegationSenderKey
			if err = d.db.First(&key, "jkt = ?", d.jkt).Error; err != nil {
				t.Fatal(err)
			}
			wantActive := change == "disabled_user"
			if key.Active != wantActive {
				t.Fatal("shutdown revived or retired an unrelated key")
			}
			// A subsequent disabled save must remain possible and cannot restore old grants.
			result, err = d.m.Get(ctx)
			if err != nil {
				t.Fatal(err)
			}
			result, err = d.m.SaveDelegation(ctx, result.Version, result.DelegationVersion, result.Delegation.Config, nil)
			if err != nil {
				t.Fatalf("disabled configuration could not be saved again: %v", err)
			}
			if result.Delegation.ActivationGeneration != after.Activation {
				t.Fatal("unchanged disabled save changed activation")
			}
			input = result.Delegation.Config
			input.Enabled = true
			_, err = d.m.SaveDelegation(ctx, result.Version, result.DelegationVersion, input, nil)
			if err != nil {
				t.Fatalf("global re-enable must not depend on a per-direction user list: %v", err)
			}
			stored, err := d.m.Get(ctx)
			if err != nil {
				t.Fatal(err)
			}
			if !stored.Delegation.Enabled || stored.DelegationVersion != result.DelegationVersion+1 {
				t.Fatal("re-enable did not persist")
			}

		})
	}
}

func TestDelegationDisabledSaveStillValidatesConfiguration(t *testing.T) {
	d := delegationSetup(t)
	input := d.state.Delegation.Config
	input.Enabled = false
	input.Resources[0].Scopes = []string{"not-a-scope"}
	_, err := d.m.SaveDelegation(context.Background(), d.state.Version, d.state.DelegationVersion, input, nil)
	var validation *ValidationError
	if !errors.As(err, &validation) {
		t.Fatalf("shutdown accepted malformed target scopes: %v", err)
	}
	current, err := d.m.Get(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if !current.Delegation.Enabled || current.DelegationVersion != d.state.DelegationVersion {
		t.Fatal("invalid configuration partially committed")
	}
}

func TestDelegationDisableStopsUnaffectedEdge(t *testing.T) {
	d := delegationSetup(t)
	ctx := context.Background()
	// An unrelated target can outlive an inactive user; the original
	// source/user/target edge below remains otherwise fully authorized.
	otherUser := d.user
	otherUser.ID = uuid.NewString()
	otherUser.Email = "other-delegation@example.test"
	if err := d.db.Create(&otherUser).Error; err != nil {
		t.Fatal(err)
	}
	state, err := d.m.SaveClient(ctx, d.state.Version, config.OIDCClient{ID: "other-target", Scopes: []string{"openid"}, RedirectURIs: []string{"https://other.example/callback"}}, true)
	if err != nil {
		t.Fatal(err)
	}
	d.cfg.Resources = append(d.cfg.Resources, servicedelegation.Resource{ClientID: "other-target", Enabled: true, Scopes: []string{"other.read"}})
	state, err = d.m.SaveDelegation(ctx, state.Version, state.DelegationVersion, d.cfg, nil)
	if err != nil {
		t.Fatal(err)
	}
	source := d.exchange(t, d.code(t))["access_token"].(string)
	issue := func() error {
		return d.m.WithProvider(ctx, func(s *Service, ctx context.Context) error {
			client, _ := s.Storage.Registration("magicdoc")
			_, err := s.delegation(ctx).Exchange(ctx, client, source, "target-api", []string{"target.read"}, d.jkt)
			return err
		})
	}
	if err = issue(); err != nil {
		t.Fatalf("healthy edge was not authorized: %v", err)
	}
	if err = d.db.Model(&store.User{}).Where("id = ?", otherUser.ID).Update("status", store.UserStatusDisabled).Error; err != nil {
		t.Fatal(err)
	}
	current, err := d.m.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	input := current.Delegation.Config
	input.Enabled = false
	state, err = d.m.SaveDelegation(ctx, current.Version, current.DelegationVersion, input, nil)
	if err != nil {
		t.Fatalf("unrelated inactive user blocked global shutdown: %v", err)
	}
	var protocol *servicedelegation.ProtocolError
	if err = issue(); !errors.As(err, &protocol) || protocol.Code != "unauthorized_client" {
		t.Fatalf("global shutdown did not block healthy edge: %v", err)
	}
	// Repairing the lifecycle prerequisite and re-enabling must not resurrect
	// pre-shutdown source snapshots; activation was advanced on shutdown.
	if err = d.db.Model(&store.User{}).Where("id = ?", otherUser.ID).Update("status", store.UserStatusActive).Error; err != nil {
		t.Fatal(err)
	}
	input = state.Delegation.Config
	input.Enabled = true
	if _, err = d.m.SaveDelegation(ctx, state.Version, state.DelegationVersion, input, nil); err != nil {
		t.Fatal(err)
	}
	protocol = nil
	if err = issue(); !errors.As(err, &protocol) || protocol.Code != "unauthorized_client" {
		t.Fatalf("re-enable resurrected old snapshot: %v", err)
	}
}
