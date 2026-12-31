package oidcprovider

import (
	"context"
	"encoding/json"
	"testing"

	"app/internal/application/servicedelegation"
	"app/internal/store"
	"github.com/golang-jwt/jwt/v5"
)

func TestDelegationAutomaticAudienceDoesNotReuseCustomAudienceGrant(t *testing.T) {
	d := delegationSetup(t)
	ctx := context.Background()
	access := d.exchange(t, d.code(t))["access_token"].(string)
	row, cfg, err := servicedelegation.ReadSettings(d.db, "")
	if err != nil {
		t.Fatal(err)
	}
	// Model a pre-upgrade custom resource ID, including its historical target row.
	cfg.Config.Resources[0].Audience = "legacy-api"
	data, _ := json.Marshal(cfg)
	if err := d.db.Model(&row).Update("payload", string(data)).Error; err != nil {
		t.Fatal(err)
	}
	if err := d.db.Model(&store.ServiceDelegationTarget{}).Where("target_client_id = ?", "target").Update("audience", "legacy-api").Error; err != nil {
		t.Fatal(err)
	}
	issue := func(audience string) (map[string]any, error) {
		var token map[string]any
		err := d.m.WithProvider(ctx, func(s *Service, ctx context.Context) error {
			client, _ := s.Storage.Registration("magicdoc")
			var err error
			token, err = s.delegation(ctx).Exchange(ctx, client, access, audience, []string{"target.read"}, d.jkt)
			return err
		})
		return token, err
	}
	for _, audience := range []string{"legacy-api", "target-api", "magicdoc-api"} {
		if _, err := issue(audience); err == nil {
			t.Fatalf("old grant accepted audience %s", audience)
		}
	}
	access = d.exchange(t, d.code(t))["access_token"].(string)
	response, err := issue("target-api")
	if err != nil {
		t.Fatal(err)
	}
	token, _, err := jwt.NewParser().ParseUnverified(response["access_token"].(string), jwt.MapClaims{})
	if err != nil || token.Claims.(jwt.MapClaims)["aud"] != "target-api" {
		t.Fatal("new token did not use the derived target audience")
	}
	for _, audience := range []string{"legacy-api", "magicdoc-api"} {
		if _, err := issue(audience); err == nil {
			t.Fatalf("fresh grant accepted foreign audience %s", audience)
		}
	}
}
