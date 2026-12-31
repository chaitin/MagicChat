package config

import (
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"strings"
	"testing"

	"github.com/go-jose/go-jose/v3"
	"golang.org/x/crypto/bcrypt"
)

func validOIDC(t *testing.T) OIDCConfig {
	t.Helper()
	key, e := rsa.GenerateKey(rand.Reader, 2048)
	if e != nil {
		t.Fatal(e)
	}
	hash, _ := bcrypt.GenerateFromPassword([]byte("test-client-secret"), bcrypt.MinCost)
	return OIDCConfig{Issuer: "https://chat.example", SigningKeys: []jose.JSONWebKey{{Key: key, KeyID: "op", Algorithm: "RS256", Use: "sig"}}, TokenSecret: strings.Repeat("ab", 32), Clients: []OIDCClient{{ID: "docs", RedirectURIs: []string{"https://docs.example/callback"}, Scopes: []string{"openid", "profile"}, ServiceScopes: []string{"identity.sessions.check"}, ClientSecretHash: string(hash)}}}
}
func TestOIDCRegistrationValidation(t *testing.T) {
	cfg := validOIDC(t)
	if e := cfg.Validate(); e != nil {
		t.Fatal(e)
	}
	for name, change := range map[string]func(*OIDCConfig){
		"http issuer":             func(c *OIDCConfig) { c.Issuer = "http://chat.example" },
		"issuer path":             func(c *OIDCConfig) { c.Issuer += "/path" },
		"short secret":            func(c *OIDCConfig) { c.TokenSecret = "ab" },
		"no private signer":       func(c *OIDCConfig) { c.SigningKeys[0] = c.SigningKeys[0].Public() },
		"duplicate signer kid":    func(c *OIDCConfig) { c.SigningKeys = append(c.SigningKeys, c.SigningKeys[0].Public()) },
		"plaintext client secret": func(c *OIDCConfig) { c.Clients[0].ClientSecretHash = "plaintext-secret" },
		"duplicate client":        func(c *OIDCConfig) { c.Clients = append(c.Clients, c.Clients[0]) },
		"callback fragment":       func(c *OIDCConfig) { c.Clients[0].RedirectURIs[0] += "#fragment" },
		"callback credentials":    func(c *OIDCConfig) { c.Clients[0].RedirectURIs[0] = "https://user:password@docs.example/callback" },
		"invalid backchannel":     func(c *OIDCConfig) { c.Clients[0].BackchannelLogoutURI = "ftp://docs.example/logout" },
		"offline delegation":      func(c *OIDCConfig) { c.Clients[0].Scopes = append(c.Clients[0].Scopes, "offline_access") },
		"user machine scope":      func(c *OIDCConfig) { c.Clients[0].ServiceScopes = append(c.Clients[0].ServiceScopes, "profile") },
	} {
		t.Run(name, func(t *testing.T) {
			data, _ := json.Marshal(cfg)
			var test OIDCConfig
			if e := json.Unmarshal(data, &test); e != nil {
				t.Fatal(e)
			}
			change(&test)
			if e := test.Validate(); e == nil {
				t.Fatal("unsafe registration accepted")
			}
		})
	}
}
func TestOIDCSigningKeySerialization(t *testing.T) {
	cfg := validOIDC(t)
	data, err := json.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	var loaded OIDCConfig
	if err := json.Unmarshal(data, &loaded); err != nil {
		t.Fatal(err)
	}
	if err := loaded.Validate(); err != nil {
		t.Fatal(err)
	}
	if loaded.SigningKeys[0].IsPublic() {
		t.Fatal("private signer lost")
	}
}

func TestOIDCClientURLs(t *testing.T) {
	cfg := validOIDC(t)
	for _, raw := range []string{
		"http://10.10.4.141:18084/studio/auth/callback",
		"https://docs.example/callback?source=chat",
		"http://localhost:3000/callback",
	} {
		cfg.Clients[0].RedirectURIs = []string{raw}
		cfg.Clients[0].PostLogoutRedirectURIs = []string{raw}
		cfg.Clients[0].BackchannelLogoutURI = raw
		if err := cfg.Validate(); err != nil {
			t.Fatalf("valid endpoint %q: %v", raw, err)
		}
	}
	for _, raw := range []string{
		"ftp://docs.example/callback", "//docs.example/callback", "/callback",
		"http:///callback", "http://:3000/callback",
		"http://user:password@docs.example/callback", "http://docs.example/callback#fragment",
		"https://*.example/callback", "http://docs.example/*", "http://docs.example/callback?",
	} {
		for _, field := range []string{"login", "logout", "notification"} {
			cl := &cfg.Clients[0]
			cl.RedirectURIs = []string{"https://docs.example/callback"}
			cl.PostLogoutRedirectURIs = nil
			cl.BackchannelLogoutURI = ""
			switch field {
			case "login":
				cl.RedirectURIs = []string{raw}
			case "logout":
				cl.PostLogoutRedirectURIs = []string{raw}
			case "notification":
				cl.BackchannelLogoutURI = raw
			}
			if err := cfg.Validate(); err == nil {
				t.Errorf("accepted invalid %s endpoint %q", field, raw)
			}
		}
	}
}
