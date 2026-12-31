package oidcprovider

import (
	"context"
	"testing"

	"app/internal/config"
)

func TestClientServiceTypePersistsAndDoesNotFollowNameOrID(t *testing.T) {
	f := setup(t)
	m := NewManager(f.db, f.s.Config.Issuer)
	state := registerManaged(t, f, m)
	client := state.Clients[0]
	if client.EffectiveServiceType() != config.OIDCServiceGeneral {
		t.Fatal("legacy client ID implied a type")
	}
	client.Name = "Documents"
	client.ServiceType = config.OIDCServiceMeeting
	state, err := m.SaveClient(context.Background(), state.Version, client, false)
	if err != nil {
		t.Fatal(err)
	}
	restarted := NewManager(f.db, f.s.Config.Issuer)
	state = mustState(t, restarted)
	if state.Clients[0].ServiceType != config.OIDCServiceMeeting {
		t.Fatal("type did not survive a restart")
	}
	// Older management clients can omit the new field without reverting it.
	client = state.Clients[0]
	client.ServiceType = ""
	state, err = restarted.SaveClient(context.Background(), state.Version, client, false)
	if err != nil || state.Clients[0].ServiceType != config.OIDCServiceMeeting {
		t.Fatalf("omitted type changed registration: %v", err)
	}
	client.ServiceType = "unknown"
	if _, err := restarted.SaveClient(context.Background(), state.Version, client, false); err == nil {
		t.Fatal("unknown type accepted")
	}
}

func TestChangingClientTypeInvalidatesHistoricalTargetApproval(t *testing.T) {
	d := delegationSetup(t)
	ctx := context.Background()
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
	oldVersion := d.state.DelegationVersion
	var client config.OIDCClient
	for _, c := range d.state.Clients {
		if c.ID == "target" {
			client = c
		}
	}
	client.ServiceType = config.OIDCServiceDocument
	state, err := d.m.SaveClient(ctx, d.state.Version, client, false)
	if err != nil {
		t.Fatal(err)
	}
	if state.DelegationVersion <= oldVersion || len(state.Delegation.Resources) != 0 {
		t.Fatal("type change retained target approval")
	}
	if err := issue(); err == nil {
		t.Fatal("historical grant worked after type change")
	}
	// Switching back and restoring the same scopes cannot restore an old grant.
	client.ServiceType = config.OIDCServiceGeneral
	state, err = d.m.SaveClient(ctx, state.Version, client, false)
	if err != nil {
		t.Fatal(err)
	}
	state, err = d.m.SaveDelegation(ctx, state.Version, state.DelegationVersion, d.cfg, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := issue(); err == nil {
		t.Fatal("historical grant revived after switching type back")
	}
	// Fresh user authorization can use the explicitly restored target.
	access = d.exchange(t, d.code(t))["access_token"].(string)
	if err := issue(); err != nil {
		t.Fatal(err)
	}
}
