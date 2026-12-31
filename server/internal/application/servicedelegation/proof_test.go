package servicedelegation

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"encoding/base64"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v3"
	"github.com/golang-jwt/jwt/v5"
)

func TestProofValidation(t *testing.T) {
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	now := time.Now().UTC()
	url := "https://chat.example/oidc/token"
	claims := jwt.MapClaims{"jti": "abcdefghijklmnopqrstuv1234", "iat": now.Unix(), "htm": "POST", "htu": url}
	sign := func(c jwt.MapClaims, private bool) string {
		token := jwt.NewWithClaims(jwt.SigningMethodES256, c)
		token.Header["typ"] = "dpop+jwt"
		jwk := jose.JSONWebKey{Key: &key.PublicKey}
		if private {
			jwk.Key = key
		}
		token.Header["jwk"] = jwk
		raw, e := token.SignedString(key)
		if e != nil {
			t.Fatal(e)
		}
		return raw
	}
	valid := sign(claims, false)
	for _, tc := range []struct {
		name, raw, method string
		duplicate         bool
		ok                bool
	}{
		{"valid", valid, "POST", false, true}, {"wrong method", valid, "GET", false, false}, {"duplicate header", valid, "POST", true, false}, {"private JWK", sign(claims, true), "POST", false, false}, {"comma header", valid + "," + valid, "POST", false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest(tc.method, url, nil)
			r.Header.Set("DPoP", tc.raw)
			if tc.duplicate {
				r.Header.Add("DPoP", tc.raw)
			}
			_, e := verifyProof(r, url, now)
			if (e == nil) != tc.ok {
				t.Fatalf("proof result: %v", e)
			}
		})
	}
	for _, iat := range []int64{now.Add(-61 * time.Second).Unix(), now.Add(6 * time.Second).Unix()} {
		c := jwt.MapClaims{}
		for k, v := range claims {
			c[k] = v
		}
		c["iat"] = iat
		r := httptest.NewRequest("POST", url, nil)
		r.Header.Set("DPoP", sign(c, false))
		if _, err := verifyProof(r, url, now); err == nil {
			t.Fatal("out-of-window proof accepted")
		}
	}
}
func TestStrictJSONAndNonceBinding(t *testing.T) {
	for _, raw := range []string{`{"enabled":false,"enabled":true}`, `{"a":{"b":1,"b":2}}`, `{} {}`, `{"unknown":true}`} {
		var c Config
		if StrictJSON([]byte(raw), &c) == nil {
			t.Fatalf("accepted %s", raw)
		}
	}
	cfg := Settings{NonceKey: base64.RawURLEncoding.EncodeToString([]byte(strings.Repeat("x", 32)))}
	now := time.Now().UTC()
	v := nonce(cfg, "issuer", "token", "instance", "jkt", now)
	if !validNonce(v, cfg, "issuer", "token", "instance", "jkt", now) {
		t.Fatal("valid nonce rejected")
	}
	for _, args := range [][4]string{{"other", "token", "instance", "jkt"}, {"issuer", "revoke", "instance", "jkt"}, {"issuer", "token", "other", "jkt"}, {"issuer", "token", "instance", "other"}} {
		if validNonce(v, cfg, args[0], args[1], args[2], args[3], now) {
			t.Fatal("unbound nonce")
		}
	}
	if validNonce(v, cfg, "issuer", "token", "instance", "jkt", now.Add(61*time.Second)) {
		t.Fatal("expired nonce accepted")
	}
}

func TestNonceAcrossReplicaClockSkew(t *testing.T) {
	cfg := Settings{NonceKey: base64.RawURLEncoding.EncodeToString([]byte(strings.Repeat("x", 32)))}
	receivedAt := time.Unix(1800000000, 0).UTC()
	for _, purpose := range []string{"token", "revoke"} {
		for _, skew := range []time.Duration{-10 * time.Second, -2 * time.Second, 0, 2 * time.Second, 5 * time.Second, 10 * time.Second} {
			issuedAt := receivedAt.Add(skew)
			raw := nonce(cfg, "issuer", purpose, "instance", "jkt", issuedAt)
			if !validNonce(raw, cfg, "issuer", purpose, "instance", "jkt", receivedAt) {
				t.Errorf("%s nonce rejected with issuing replica clock skew %v", purpose, skew)
			}
			if validNonce(raw, cfg, "issuer", purpose, "instance", "jkt", issuedAt.Add(60*time.Second)) {
				t.Errorf("%s nonce accepted at expiration", purpose)
			}
		}
		raw := nonce(cfg, "issuer", purpose, "instance", "jkt", receivedAt.Add(11*time.Second))
		if validNonce(raw, cfg, "issuer", purpose, "instance", "jkt", receivedAt) {
			t.Error("nonce from outside permitted replica skew accepted")
		}
	}
	if proofTimeValid(proof{IssuedAt: receivedAt.Add(6 * time.Second)}, receivedAt) {
		t.Fatal("nonce skew must not extend the proof iat window")
	}
}

func TestMagicDocScopeCatalogAndValidation(t *testing.T) {
	catalog := MagicDocScopeCatalog()
	if len(catalog) != 19 {
		t.Fatalf("MagicDoc scope catalog has %d entries, want 19", len(catalog))
	}
	seen := map[string]bool{}
	for _, definition := range catalog {
		if seen[definition.Scope] || definition.Description == "" || !validResourceScopes("document", []string{definition.Scope}) {
			t.Fatalf("invalid catalog entry: %+v", definition)
		}
		seen[definition.Scope] = true
	}
	for _, scopes := range [][]string{nil, {}, {"magicdoc.documents.*"}, {"magicdoc.documents.unknown"}, {"MagicDoc.documents.read"}, {"magicdoc.documents.Read"}, {"other.read"}, {"magicdoc.documents.read", "magicdoc.documents.read"}} {
		if validResourceScopes("document", scopes) {
			t.Fatalf("invalid MagicDoc scopes accepted: %v", scopes)
		}
	}
	if validResourceScopes("general", []string{"magicdoc.unknown"}) {
		t.Fatal("custom audience bypassed MagicDoc scope validation")
	}
	if !validResourceScopes("general", []string{"meetings.read"}) {
		t.Fatal("other service scope namespace was restricted")
	}
}
