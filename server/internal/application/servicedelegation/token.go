package servicedelegation

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"app/internal/config"
	"app/internal/store"
	"github.com/golang-jwt/jwt/v5"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func tokenClaims(issuer string, o store.ServiceDelegationOrigin, t store.ServiceDelegationTarget, token store.ServiceDelegationToken) jwt.MapClaims {
	return jwt.MapClaims{"iss": issuer, "aud": t.Audience, "sub": o.Subject, "client_id": o.SourceClientID, "sid": t.SID, "scope": token.Scopes, "iat": token.IssuedAt.Unix(), "exp": token.ExpiresAt.Unix(), "jti": token.JTI, "cnf": map[string]string{"jkt": token.JKT}}
}
func signToken(cfg Settings, issuer string, o store.ServiceDelegationOrigin, t store.ServiceDelegationTarget, record store.ServiceDelegationToken) (string, error) {
	if len(cfg.SigningKeys) == 0 {
		return "", fmt.Errorf("delegation signing key unavailable")
	}
	token := jwt.NewWithClaims(jwt.SigningMethodRS256, tokenClaims(issuer, o, t, record))
	token.Header["typ"] = "at+jwt"
	token.Header["kid"] = cfg.SigningKeys[0].KeyID
	return token.SignedString(cfg.SigningKeys[0].Key)
}

// Historical revocation verifies signature/purpose and types, allowing expired JWTs.
func verifyHistorical(cfg Settings, issuer, raw string) (map[string]json.RawMessage, error) {
	parts := strings.Split(raw, ".")
	if len(parts) != 3 {
		return nil, reject("invalid_request")
	}
	h, err := objectSegment(parts[0])
	if err != nil {
		return nil, reject("invalid_request")
	}
	if stringField(h, "alg") != "RS256" || stringField(h, "typ") != "at+jwt" {
		return nil, reject("invalid_request")
	}
	for k := range h {
		if k != "typ" && k != "alg" && k != "kid" {
			return nil, reject("invalid_request")
		}
	}
	m, err := objectSegment(parts[1])
	if err != nil {
		return nil, reject("invalid_request")
	}
	_, err = jwt.Parse(raw, func(t *jwt.Token) (any, error) {
		for _, key := range cfg.SigningKeys {
			if key.KeyID == stringField(h, "kid") {
				return key.Public().Key, nil
			}
		}
		return nil, fmt.Errorf("unknown delegation key")
	}, jwt.WithValidMethods([]string{"RS256"}), jwt.WithoutClaimsValidation())
	if err != nil || stringField(m, "iss") != issuer {
		return nil, reject("invalid_request")
	}
	for _, k := range []string{"aud", "sub", "client_id", "sid", "scope", "jti"} {
		if stringField(m, k) == "" {
			return nil, reject("invalid_request")
		}
	}
	iat, e := numberField(m, "iat")
	if e != nil {
		return nil, reject("invalid_request")
	}
	exp, e := numberField(m, "exp")
	if e != nil || exp <= iat || iat > time.Now().Add(5*time.Second).Unix() {
		return nil, reject("invalid_request")
	}
	if _, present := m["nbf"]; present {
		if _, e = numberField(m, "nbf"); e != nil {
			return nil, reject("invalid_request")
		}
	}
	var cnf struct {
		JKT string `json:"jkt"`
	}
	if StrictJSON(m["cnf"], &cnf) != nil || !jktValid(cnf.JKT) {
		return nil, reject("invalid_request")
	}
	return m, nil
}
func (s *Service) Revoke(ctx context.Context, client config.OIDCClient, raw, audience string) (map[string]string, error) {
	_, cfg, err := ReadSettings(s.DB, "SHARE")
	if err != nil {
		return nil, err
	}
	claims, err := verifyHistorical(cfg, s.Issuer, raw)
	if err != nil {
		return nil, err
	}
	if stringField(claims, "client_id") != client.ID || audience != "" && audience != stringField(claims, "aud") {
		return nil, reject("invalid_request")
	}
	scope := "delegation_token"
	if audience != "" {
		scope = "delegation_target"
	}
	response := map[string]string{"revocation_scope": scope}
	// Resolve rows first, then lock origin/target before the token to keep lock order.
	var token store.ServiceDelegationToken
	err = s.DB.First(&token, "jti = ?", stringField(claims, "jti")).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return response, nil
	}
	if err != nil {
		return nil, err
	}
	var t store.ServiceDelegationTarget
	if err = s.DB.Clauses(clause.Locking{Strength: "UPDATE"}).First(&t, "id = ?", token.TargetID).Error; err != nil {
		return nil, err
	}
	var o store.ServiceDelegationOrigin
	if err = s.DB.First(&o, "id = ?", t.OriginID).Error; err != nil {
		return nil, err
	}
	if o.SourceInstance != client.InstanceID {
		return nil, reject("invalid_request")
	}
	expected := tokenClaims(s.Issuer, o, t, token)
	for _, k := range []string{"iss", "aud", "sub", "client_id", "sid", "scope", "jti"} {
		if stringField(claims, k) != expected[k] {
			return nil, reject("invalid_request")
		}
	}
	for _, k := range []string{"iat", "exp"} {
		actual, e := numberField(claims, k)
		if e != nil || actual != expected[k] {
			return nil, reject("invalid_request")
		}
	}
	var cnf struct {
		JKT string `json:"jkt"`
	}
	if StrictJSON(claims["cnf"], &cnf) != nil || cnf.JKT != token.JKT {
		return nil, reject("invalid_request")
	}
	if audience != "" {
		err = s.DB.Model(&t).Update("revoked", true).Error
	} else {
		err = s.DB.Model(&token).Update("revoked", true).Error
	}
	if err != nil {
		return nil, err
	}
	audit(ctx, scope, o, t, token)
	return response, nil
}

type requestIDKey struct{}

func audit(ctx context.Context, result string, o store.ServiceDelegationOrigin, t store.ServiceDelegationTarget, token store.ServiceDelegationToken) {
	slog.InfoContext(ctx, "service delegation", "result", result, "request_id", ctx.Value(requestIDKey{}), "subject", o.Subject, "source_client_id", o.SourceClientID, "source_instance", o.SourceInstance, "target_client_id", t.TargetClientID, "target_instance", t.TargetInstance, "grant_id", o.GrantID, "target_id", t.ID, "jti", token.JTI, "configuration_version", t.PolicyVersion, "scopes", token.Scopes)
}
