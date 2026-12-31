package oidcprovider

import (
	"context"
	"fmt"

	"app/internal/config"

	"github.com/go-jose/go-jose/v3"
	"github.com/ory/fosite/token/jwt"
)

// signingKeyRing issues tokens using only the current private key, and verifies
// hints using the explicitly retained public key selected by kid. Both Fosite's
// authorization validator and ID Token strategy use the same ring.
type signingKeyRing struct {
	*jwt.DefaultSigner
	keys []jose.JSONWebKey
}

func newSigningKeyRing(cfg *config.OIDCConfig) *signingKeyRing {
	return &signingKeyRing{DefaultSigner: &jwt.DefaultSigner{GetPrivateKey: func(context.Context) (interface{}, error) { return cfg.SigningKeys[0].Key, nil }}, keys: cfg.SigningKeys}
}
func (s *signingKeyRing) Decode(_ context.Context, raw string) (*jwt.Token, error) {
	return jwt.ParseWithClaims(raw, jwt.MapClaims{}, func(token *jwt.Token) (interface{}, error) {
		if token.Method != jose.RS256 || token.Header["typ"] == "at+jwt" {
			return nil, fmt.Errorf("unsupported hint signing algorithm")
		}
		kid, _ := token.Header["kid"].(string)
		for _, key := range s.keys {
			if key.KeyID == kid {
				return key.Public().Key, nil
			}
		}
		return nil, fmt.Errorf("unknown hint signing key")
	})
}
func (s *signingKeyRing) Validate(ctx context.Context, raw string) (string, error) {
	if _, err := s.Decode(ctx, raw); err != nil {
		return "", err
	}
	return s.GetSignature(ctx, raw)
}
