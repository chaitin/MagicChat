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
	"gorm.io/gorm"
)

func TestActiveSenderRejectsCallbacksWithoutValidJWKSDiscovery(t *testing.T) {
	for _, callbacks := range [][]string{
		{"https://docs.example/callback", "https://other.example/callback"},
		{"http://localhost/callback"},
	} {
		t.Run(callbacks[len(callbacks)-1], func(t *testing.T) {
			d := delegationSetup(t)
			ctx := context.Background()
			before := mustState(t, d.m)
			var source config.OIDCClient
			for _, c := range before.Clients {
				if c.ID == "magicdoc" {
					source = c
				}
			}
			source.RedirectURIs = callbacks
			_, err := d.m.SaveClient(ctx, before.Version, source, false)
			var validation *ValidationError
			if !errors.As(err, &validation) {
				t.Fatalf("invalid discovery edit must fail validation: %v", err)
			}
			after := mustState(t, d.m)
			if after.Version != before.Version || after.DelegationVersion != before.DelegationVersion {
				t.Fatal("rejected edit advanced configuration versions")
			}
			for _, c := range after.Clients {
				if c.ID == source.ID {
					if len(c.RedirectURIs) != 1 || c.RedirectURIs[0] != "https://docs.example/callback" {
						t.Fatal("rejected edit changed callback registration")
					}
					if active, err := servicedelegation.ActiveKey(d.db, c, d.jkt); err != nil || !active {
						t.Fatalf("rejected edit invalidated trusted snapshot: %v", err)
					}
				}
			}
		})
	}
}

func TestSenderCallbackRevertCannotRestoreSnapshotOrPendingFetch(t *testing.T) {
	d := delegationSetup(t)
	ctx := context.Background()
	var source config.OIDCClient
	for _, client := range d.state.Clients {
		if client.ID == "magicdoc" {
			source = client
		}
	}
	row, cfg, err := servicedelegation.ReadSettings(d.db, "")
	if err != nil {
		t.Fatal(err)
	}
	snapshot := cfg.JWKSSnapshots[source.ID]
	snapshot.SyncedAt = time.Now().Add(-time.Minute)
	cfg.JWKSSnapshots[source.ID] = snapshot
	data, _ := json.Marshal(cfg)
	if err := d.db.Model(&row).Update("payload", string(data)).Error; err != nil {
		t.Fatal(err)
	}
	jobs, err := d.m.planDelegationJWKS(ctx)
	if err != nil || len(jobs) != 1 {
		t.Fatalf("plan: %v %v", jobs, err)
	}
	oldJob := jobs[0]
	assertKey := func(want bool) {
		t.Helper()
		state, err := d.m.Get(ctx)
		if err != nil {
			t.Fatal(err)
		}
		for _, c := range state.Clients {
			if c.ID == source.ID {
				got, err := servicedelegation.ActiveKey(d.db, c, d.jkt)
				if err != nil || got != want {
					t.Fatalf("active=%v want=%v err=%v", got, want, err)
				}
			}
		}
	}
	assertKey(true)
	source.RedirectURIs = []string{"https://changed.example/callback"}
	state, err := d.m.SaveClient(ctx, d.state.Version, source, false)
	if err != nil {
		t.Fatal(err)
	}
	if state.DelegationVersion <= d.state.DelegationVersion {
		t.Fatal("origin edit did not advance delegation fence")
	}
	assertKey(false)
	source.RedirectURIs = []string{"https://docs.example/callback"}
	state, err = d.m.SaveClient(ctx, state.Version, source, false)
	if err != nil {
		t.Fatal(err)
	}
	assertKey(false)
	if err := d.db.Transaction(func(tx *gorm.DB) error {
		var stored store.OIDCSettings
		if err := tx.First(&stored, "id = 1").Error; err != nil {
			return err
		}
		current, err := d.m.decode(stored)
		if err != nil {
			return err
		}
		return servicedelegation.ApplyJWKS(tx, current.Clients, oldJob, []string{d.jkt}, time.Now())
	}); err != nil {
		t.Fatal(err)
	}
	assertKey(false)
	seedSenderJWKS(t, d.m, source.ID, d.jkt)
	assertKey(true)
	// Numeric port normalization and callback path edits keep the same origin.
	before := state.DelegationVersion
	source.RedirectURIs = []string{"https://DOCS.example:00443/new-path"}
	state, err = d.m.SaveClient(ctx, state.Version, source, false)
	if err != nil || state.DelegationVersion != before {
		t.Fatalf("equivalent origin invalidated trust: %v", err)
	}
	assertKey(true)
}

func TestLegacySenderConflictsDoNotBlockUnrelatedOIDCSaves(t *testing.T) {
	d := delegationSetup(t)
	ctx := context.Background()
	other := config.OIDCClient{ID: "legacy-other", RedirectURIs: []string{"https://docs.example/other-callback"}, Scopes: []string{"openid"}}
	state, err := d.m.SaveClient(ctx, d.state.Version, other, true)
	if err != nil {
		t.Fatal(err)
	}
	row, cfg, err := servicedelegation.ReadSettings(d.db, "")
	if err != nil {
		t.Fatal(err)
	}
	cfg.AccessModel = ""
	cfg.Config.Senders = append(cfg.Config.Senders, servicedelegation.Sender{ClientID: other.ID})
	for _, c := range state.Clients {
		if c.ID == other.ID {
			cfg.Instances[c.ID] = c.InstanceID
		}
	}
	data, _ := json.Marshal(cfg)
	if err := d.db.Model(&row).Update("payload", string(data)).Error; err != nil {
		t.Fatal(err)
	}
	login := config.OIDCClient{ID: "login-only", RedirectURIs: []string{"https://login.example/callback"}, Scopes: []string{"openid"}}
	state, err = d.m.SaveClient(ctx, state.Version, login, true)
	if err != nil {
		t.Fatal("unrelated creation blocked:", err)
	}
	login.Name = "Updated login"
	state, err = d.m.SaveClient(ctx, state.Version, login, false)
	if err != nil {
		t.Fatal("unrelated edit blocked:", err)
	}
	for _, c := range state.Clients {
		if c.ID == "magicdoc" {
			c.Name = "Rename legacy sender"
			state, err = d.m.SaveClient(ctx, state.Version, c, false)
			if err != nil {
				t.Fatal("metadata edit blocked:", err)
			}
		}
	}
	if state.Delegation.Enabled || !state.Delegation.ApprovalRequired {
		t.Fatal("unrelated save approved legacy delegation")
	}
	// Repairing one legacy endpoint is allowed, but introducing a conflict later is rejected.
	other.RedirectURIs = []string{"https://repaired.example/callback"}
	state, err = d.m.SaveClient(ctx, state.Version, other, false)
	if err != nil {
		t.Fatal("could not repair legacy conflict:", err)
	}
	other.RedirectURIs = []string{"https://docs.example:00443/again"}
	if _, err := d.m.SaveClient(ctx, state.Version, other, false); err == nil {
		t.Fatal("new conflict was accepted")
	}
}

func TestRecreatedLoginClientDoesNotBlockDelegationRestrictions(t *testing.T) {
	for _, callback := range []string{"http://login.example/callback", "https://target.example/login-callback"} {
		t.Run(callback, func(t *testing.T) {
			d := delegationSetup(t)
			ctx := context.Background()
			input := d.state.Delegation.Config
			input.Senders = append(input.Senders, servicedelegation.Sender{ClientID: "target"})
			state, err := d.m.SaveDelegation(ctx, d.state.Version, d.state.DelegationVersion, input, nil)
			if err != nil {
				t.Fatal(err)
			}
			var source config.OIDCClient
			for _, c := range state.Clients {
				if c.ID == "magicdoc" {
					source = c
				}
			}
			oldInstance := source.InstanceID
			state, err = d.m.DeleteClient(ctx, state.Version, source.ID)
			if err != nil {
				t.Fatal(err)
			}
			source.RedirectURIs = []string{callback}
			state, err = d.m.SaveClient(ctx, state.Version, source, true)
			if err != nil {
				t.Fatal("ordinary OIDC registration blocked by stale delegation binding:", err)
			}
			input = state.Delegation.Config
			input.Resources[0].Enabled = false
			state, err = d.m.SaveDelegation(ctx, state.Version, state.DelegationVersion, input, nil)
			if err != nil || !state.Delegation.Enabled || state.Delegation.Resources[0].Enabled {
				t.Fatalf("unapproved sender blocked target restriction: %v", err)
			}
			mismatch := false
			for _, binding := range state.Delegation.Bindings {
				if binding.ClientID == source.ID {
					mismatch = binding.Mismatch && binding.Instance == oldInstance
				}
			}
			if !mismatch {
				t.Fatal("restriction implicitly approved the recreated source")
			}
			jobs, err := d.m.planDelegationJWKS(ctx)
			if err != nil || len(jobs) != 1 || jobs[0].ClientID != "target" {
				t.Fatalf("unapproved sender blocked healthy source synchronization: %v %v", jobs, err)
			}
		})
	}
}
