package oidcprovider

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"app/internal/application/servicedelegation"
	"github.com/golang-jwt/jwt/v5"
)

func TestDelegationMagicMeetScopeIssuance(t *testing.T) {
	d := delegationSetup(t)
	ctx := context.Background()
	scopes := []string{}
	for _, definition := range servicedelegation.MagicMeetScopeCatalog() {
		scopes = append(scopes, definition.Scope)
	}
	audience := servicedelegation.AudienceForClient(d.cfg.Resources[0].ClientID)
	d.cfg.Resources[0].Scopes = scopes
	state, err := d.m.SaveDelegation(ctx, d.state.Version, d.state.DelegationVersion, d.cfg, nil)
	if err != nil {
		t.Fatal(err)
	}
	state, err = d.m.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	meetingOptions := []string{}
	documentOptions := 0
	for _, definition := range state.Delegation.ScopeCatalog {
		if strings.HasPrefix(definition.Scope, "magicmeet.") {
			meetingOptions = append(meetingOptions, definition.Scope)
		}
		if strings.HasPrefix(definition.Scope, "magicdoc.") {
			documentOptions++
		}
	}
	if !slices.Equal(meetingOptions, scopes) || documentOptions != 19 {
		t.Fatal("management response did not retain both complete service catalogs")
	}
	access := d.exchange(t, d.code(t))["access_token"].(string)
	postgres := d.db.Dialector.Name() == "postgres"
	if postgres {
		d.ready(t)
		t.Setenv("MAGICCHAT_DELEGATION_CLIENT_RATE", "1000")
		t.Setenv("MAGICCHAT_DELEGATION_GRANT_RATE", "1000")
	}
	issue := func(access string, requested []string) (map[string]any, error) {
		if postgres {
			form := exchangeForm(access)
			form.Set("audience", audience)
			form.Set("scope", strings.Join(requested, " "))
			rec := d.attempt(t, "/oidc/token", form)
			if rec.Code != 200 {
				return nil, errors.New(rec.Body.String())
			}
			return tokens(t, rec), nil
		}
		var response map[string]any
		err := d.m.WithProvider(ctx, func(s *Service, ctx context.Context) error {
			client, _ := s.Storage.Registration("magicdoc")
			var e error
			response, e = s.delegation(ctx).Exchange(ctx, client, access, audience, requested, d.jkt)
			return e
		})
		return response, err
	}
	cases := [][]string{}
	for _, scope := range scopes {
		cases = append(cases, []string{scope})
	}
	cases = append(cases,
		[]string{"magicmeet.meetings.create", "magicmeet.invitations.create"},
		[]string{"magicmeet.meetings.read", "magicmeet.links.read"},
		[]string{"magicmeet.participants.write", "magicmeet.participants.manage"},
		[]string{"magicmeet.preferences.read", "magicmeet.preferences.write"},
		[]string{"magicmeet.meetings.create", "magicmeet.invitations.create", "magicmeet.links.write"},
	)
	checks := []servicedelegation.Check{}
	expected := map[string]string{}
	for _, requested := range cases {
		issued, err := issue(access, requested)
		if err != nil {
			t.Fatalf("issue %v: %v", requested, err)
		}
		want := slices.Clone(requested)
		slices.Sort(want)
		if issued["scope"] != strings.Join(want, " ") || issued["token_type"] != "DPoP" {
			t.Fatalf("scope request %v expanded or changed type: %v", requested, issued["scope"])
		}
		parsed, _, err := jwt.NewParser().ParseUnverified(issued["access_token"].(string), jwt.MapClaims{})
		if err != nil {
			t.Fatal(err)
		}
		claims := parsed.Claims.(jwt.MapClaims)
		cnf, ok := claims["cnf"].(map[string]any)
		if !ok || cnf["jkt"] != d.jkt || claims["aud"] != audience || claims["sub"] != d.user.ID || claims["client_id"] != "magicdoc" || claims["scope"] != issued["scope"] {
			t.Fatal("meeting token lost authoritative identity/scope binding")
		}
		checks = append(checks, servicedelegation.Check{Subject: d.user.ID, SID: claims["sid"].(string), TokenID: claims["jti"].(string)})
		expected[claims["jti"].(string)] = issued["scope"].(string)
	}
	if postgres {
		err = d.m.WithCheckProvider(ctx, func(s *Service, ctx context.Context) error {
			target, _ := s.Storage.Registration("target")
			started := time.Now().UTC()
			results, err := s.delegation(ctx).Check(ctx, target, checks, started)
			if err != nil {
				return err
			}
			if len(results) != len(checks) {
				t.Fatal("online check omitted meeting tokens")
			}
			for _, result := range results {
				if !result.Active || !result.DelegationActive || result.Scope != expected[result.TokenID] || result.Audience != audience || result.DPoPJKT != d.jkt || !result.ValidUntil.After(started) || result.ValidUntil.After(started.Add(5*time.Second)) {
					t.Fatalf("meeting scope lease mismatch: %+v", result)
				}
			}
			// A machine client cannot check meeting jtis issued to another target.
			other, _ := s.Storage.Registration("magicdoc")
			results, err = s.delegation(ctx).Check(ctx, other, checks, started)
			if err != nil {
				return err
			}
			for _, result := range results {
				if result.Active || result.ClientID != "" || result.Scope != "" {
					t.Fatal("meeting grant leaked across target instances")
				}
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	for _, scope := range []string{"magicmeet.meetings.unknown", "magicmeet.meetings.*", "MagicMeet.meetings.read", "magicmeet.meetings.Read", "magicmeet.meetings.join", "magicmeet.meetings.takeover", "magicdoc.documents.unknown", "meetings"} {
		bad := d.cfg
		bad.Resources = slices.Clone(d.cfg.Resources)
		bad.Resources[0].Scopes = []string{scope}
		if _, err = d.m.SaveDelegation(ctx, state.Version, state.DelegationVersion, bad, nil); err == nil {
			t.Fatalf("invalid meeting scope approved: %s", scope)
		}
	}
	for _, machine := range []bool{false, true} {
		client := state.Clients[0]
		if machine {
			client.ServiceScopes = append(slices.Clone(client.ServiceScopes), "magicmeet.meetings.read")
		} else {
			client.Scopes = append(slices.Clone(client.Scopes), "magicmeet.meetings.read")
		}
		if _, err = d.m.SaveClient(ctx, state.Version, client, false); err == nil {
			t.Fatal("meeting business scope became ordinary OIDC login/machine scope")
		}
	}
	// Permissions are exact: approving settings writes neither grants reads nor
	// ending meetings, inviting users, controlling media, or crossing services.
	d.cfg.Resources[0].Scopes = []string{"magicmeet.meetings.write"}
	state, err = d.m.SaveDelegation(ctx, state.Version, state.DelegationVersion, d.cfg, nil)
	if err != nil {
		t.Fatal(err)
	}
	access = d.exchange(t, d.code(t))["access_token"].(string)
	for _, denied := range []string{"magicmeet.meetings.read", "magicmeet.meetings.end", "magicmeet.invitations.create", "magicmeet.media.connect", "magicdoc.documents.read"} {
		err = d.m.WithProvider(ctx, func(s *Service, ctx context.Context) error {
			client, _ := s.Storage.Registration("magicdoc")
			_, e := s.delegation(ctx).Exchange(ctx, client, access, audience, []string{denied}, d.jkt)
			return e
		})
		var protocol *servicedelegation.ProtocolError
		if !errors.As(err, &protocol) || protocol.Code != "invalid_scope" {
			t.Fatalf("unapproved %s was not rejected: %v", denied, err)
		}
	}
	issued, err := issue(access, []string{"magicmeet.meetings.write"})
	if err != nil || issued["scope"] != "magicmeet.meetings.write" {
		t.Fatalf("minimal write scope failed: %v", err)
	}
}
