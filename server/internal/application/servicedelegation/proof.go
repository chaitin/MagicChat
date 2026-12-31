package servicedelegation

import (
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/go-jose/go-jose/v3"
	"github.com/golang-jwt/jwt/v5"
)

// Each replica may differ from UTC by up to five seconds, so two replicas
// can be ten seconds apart. This only bounds nonce issuance in the future;
// expiration, proof iat and the five-second authorization lease stay strict.
const maxReplicaClockSkew = 10 * time.Second

type proof struct {
	JKT, JTI, Nonce string
	IssuedAt        time.Time
}

func objectSegment(raw string) (map[string]json.RawMessage, error) {
	data, err := base64.RawURLEncoding.DecodeString(raw)
	if err != nil {
		return nil, err
	}
	var m map[string]json.RawMessage
	if err = StrictJSON(data, &m); err != nil {
		return nil, err
	}
	if m == nil {
		return nil, fmt.Errorf("object required")
	}
	return m, nil
}
func stringField(m map[string]json.RawMessage, k string) string {
	var v string
	_ = json.Unmarshal(m[k], &v)
	return v
}
func numberField(m map[string]json.RawMessage, k string) (int64, error) {
	var v json.Number
	if len(m[k]) == 0 || m[k][0] == '"' {
		return 0, fmt.Errorf("number required")
	}
	if err := json.Unmarshal(m[k], &v); err != nil {
		return 0, err
	}
	return v.Int64()
}
func publicProofKey(raw json.RawMessage) (jose.JSONWebKey, error) {
	var m map[string]json.RawMessage
	if err := StrictJSON(raw, &m); err != nil {
		return jose.JSONWebKey{}, err
	}
	for k := range m {
		if k != "kty" && k != "crv" && k != "x" && k != "y" && k != "kid" && k != "alg" && k != "use" {
			return jose.JSONWebKey{}, fmt.Errorf("unsupported JWK field")
		}
	}
	if stringField(m, "kty") != "EC" || stringField(m, "crv") != "P-256" {
		return jose.JSONWebKey{}, fmt.Errorf("P-256 required")
	}
	for _, k := range []string{"x", "y"} {
		b, err := base64.RawURLEncoding.DecodeString(stringField(m, k))
		if err != nil || len(b) != 32 {
			return jose.JSONWebKey{}, fmt.Errorf("invalid coordinate")
		}
	}
	var key jose.JSONWebKey
	if err := json.Unmarshal(raw, &key); err != nil {
		return key, err
	}
	pub, ok := key.Key.(*ecdsa.PublicKey)
	if !ok || pub.Curve != elliptic.P256() || !pub.Curve.IsOnCurve(pub.X, pub.Y) || !key.IsPublic() || !key.Valid() {
		return key, fmt.Errorf("invalid proof key")
	}
	return key, nil
}
func verifyProof(r *http.Request, externalURL string, now time.Time) (proof, error) {
	var result proof
	headers := r.Header.Values("DPoP")
	if len(headers) != 1 || len(headers[0]) > 8192 || strings.Contains(headers[0], ",") {
		return result, reject("invalid_dpop_proof")
	}
	parts := strings.Split(headers[0], ".")
	if len(parts) != 3 {
		return result, reject("invalid_dpop_proof")
	}
	h, e := objectSegment(parts[0])
	if e != nil {
		return result, reject("invalid_dpop_proof")
	}
	if stringField(h, "typ") != "dpop+jwt" || stringField(h, "alg") != "ES256" {
		return result, reject("invalid_dpop_proof")
	}
	for k := range h {
		if k != "typ" && k != "alg" && k != "jwk" {
			return result, reject("invalid_dpop_proof")
		}
	}
	key, e := publicProofKey(h["jwk"])
	if e != nil {
		return result, reject("invalid_dpop_proof")
	}
	m, e := objectSegment(parts[1])
	if e != nil {
		return result, reject("invalid_dpop_proof")
	}
	_, e = jwt.Parse(headers[0], func(*jwt.Token) (any, error) { return key.Key, nil }, jwt.WithValidMethods([]string{"ES256"}), jwt.WithoutClaimsValidation())
	if e != nil {
		return result, reject("invalid_dpop_proof")
	}
	iat, e := numberField(m, "iat")
	if e != nil {
		return result, reject("invalid_dpop_proof")
	}
	result.IssuedAt = time.Unix(iat, 0).UTC()
	result.JTI = stringField(m, "jti")
	result.Nonce = stringField(m, "nonce")
	if len(result.JTI) < 22 || len(result.JTI) > 128 || stringField(m, "htm") != r.Method || stringField(m, "htu") != externalURL || !proofTimeValid(result, now) {
		return result, reject("invalid_dpop_proof")
	}
	for _, b := range []byte(result.JTI) {
		if b < 33 || b > 126 {
			return result, reject("invalid_dpop_proof")
		}
	}
	hash, e := key.Thumbprint(crypto.SHA256)
	if e != nil {
		return result, e
	}
	result.JKT = base64.RawURLEncoding.EncodeToString(hash)
	return result, nil
}
func proofTimeValid(p proof, now time.Time) bool {
	return !p.IssuedAt.Before(now.Add(-60*time.Second)) && !p.IssuedAt.After(now.Add(5*time.Second))
}
func nonce(cfg Settings, issuer, purpose, instance, jkt string, now time.Time) string {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return ""
	}
	data, _ := json.Marshal([]any{issuer, purpose, instance, jkt, now.Add(60 * time.Second).Unix(), base64.RawURLEncoding.EncodeToString(b)})
	body := base64.RawURLEncoding.EncodeToString(data)
	key, _ := base64.RawURLEncoding.DecodeString(cfg.NonceKey)
	m := hmac.New(sha256.New, key)
	m.Write([]byte("delegation-nonce-v1\x00" + body))
	return body + "." + base64.RawURLEncoding.EncodeToString(m.Sum(nil))
}
func validNonce(raw string, cfg Settings, issuer, purpose, instance, jkt string, now time.Time) bool {
	if len(raw) > 2048 || cfg.NonceKey == "" {
		return false
	}
	parts := strings.Split(raw, ".")
	if len(parts) != 2 {
		return false
	}
	key, e := base64.RawURLEncoding.DecodeString(cfg.NonceKey)
	if e != nil || len(key) != 32 {
		return false
	}
	sig, e := base64.RawURLEncoding.DecodeString(parts[1])
	if e != nil {
		return false
	}
	m := hmac.New(sha256.New, key)
	m.Write([]byte("delegation-nonce-v1\x00" + parts[0]))
	if !hmac.Equal(m.Sum(nil), sig) {
		return false
	}
	data, e := base64.RawURLEncoding.DecodeString(parts[0])
	if e != nil {
		return false
	}
	var fields []json.RawMessage
	if json.Unmarshal(data, &fields) != nil || len(fields) != 6 {
		return false
	}
	for i, v := range []string{issuer, purpose, instance, jkt} {
		var actual string
		if json.Unmarshal(fields[i], &actual) != nil || actual != v {
			return false
		}
	}
	var exp int64
	if json.Unmarshal(fields[4], &exp) != nil {
		return false
	}
	return now.Before(time.Unix(exp, 0)) && !time.Unix(exp, 0).After(now.Add(60*time.Second+maxReplicaClockSkew))
}
