package servicedelegation

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/google/uuid"
	"log/slog"
	"mime"
	"net/http"
	"strings"
	"time"

	"app/internal/config"
	"gorm.io/gorm"
)

// Run releases its connection on return. Final=true additionally locks the source
// client, after the original OIDC config lock and before delegation config locks.
type Run func(context.Context, string, bool, func(*Service, context.Context) error) error

func respond(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Pragma", "no-cache")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
func protocolFailure(w http.ResponseWriter, err error) {
	var pe *ProtocolError
	if errors.As(err, &pe) {
		if pe.Status == 401 {
			w.Header().Set("WWW-Authenticate", `Basic realm="oidc"`)
		}
		if pe.Status == 429 {
			w.Header().Set("Retry-After", "1")
		}
		respond(w, pe.Status, map[string]string{"error": pe.Code})
		return
	}
	slog.Error("delegation request failed", "error", err)
	respond(w, 500, map[string]string{"error": "server_error"})
}

// Dispatch parses before any provider transaction or Atomic wrapper. Once a
// request is classified as delegation, errors cannot fall back to legacy grants.
func Dispatch(w http.ResponseWriter, r *http.Request, issuer string, db *gorm.DB, run Run, guard *ReplayGuard) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 32<<10)
	if err := r.ParseForm(); err != nil {
		protocolFailure(w, reject("invalid_request"))
		return true
	}
	tokenEndpoint := r.URL.Path == "/oidc/token"
	operation := "revoke"
	if tokenEndpoint {
		operation = "token"
	}
	isDelegation := tokenEndpoint && r.PostForm.Get("grant_type") == ExchangeGrant || !tokenEndpoint && (r.PostForm.Has("delegation_audience") || strings.Count(r.PostForm.Get("token"), ".") == 2)
	if !isDelegation {
		if len(r.Header.Values("DPoP")) > 0 {
			protocolFailure(w, reject("invalid_dpop_proof"))
			return true
		}
		return false
	}
	requestID := uuid.NewString()
	w.Header().Set("X-Request-ID", requestID)
	r = r.WithContext(context.WithValue(r.Context(), requestIDKey{}, requestID))
	content, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || content != "application/x-www-form-urlencoded" || r.Method != "POST" || r.URL.RawQuery != "" || r.Header.Get("Origin") != "" || r.Header.Get("Sec-Fetch-Site") != "" {
		protocolFailure(w, reject("invalid_request"))
		return true
	}
	allowed := map[string]bool{"client_id": true}
	if tokenEndpoint {
		for _, k := range []string{"grant_type", "subject_token", "subject_token_type", "requested_token_type", "audience", "scope"} {
			allowed[k] = true
		}
	} else {
		for _, k := range []string{"token", "token_type_hint", "delegation_audience"} {
			allowed[k] = true
		}
	}
	for k, v := range r.PostForm {
		if !allowed[k] || len(v) != 1 || v[0] == "" {
			protocolFailure(w, reject("invalid_request"))
			return true
		}
	}
	scopes := strings.Split(r.PostForm.Get("scope"), " ")
	if tokenEndpoint && (r.PostForm.Get("subject_token") == "" || r.PostForm.Get("subject_token_type") != AccessTokenType || r.PostForm.Has("requested_token_type") && r.PostForm.Get("requested_token_type") != AccessTokenType || r.PostForm.Get("audience") == "" || !validScopes(scopes)) || !tokenEndpoint && (r.PostForm.Get("token") == "" || r.PostForm.Has("token_type_hint") && r.PostForm.Get("token_type_hint") != "access_token") {
		protocolFailure(w, reject("invalid_request"))
		return true
	}
	if !guard.allowEntry() {
		protocolFailure(w, &ProtocolError{"rate_limited", 429})
		return true
	}
	var client config.OIDCClient
	var p proof
	var challenge string
	err = run(r.Context(), "", false, func(s *Service, ctx context.Context) error {
		var e error
		client, e = s.Identity.AuthenticateClient(ctx, r)
		if e != nil {
			return e
		}
		if !guard.allowClient(client.InstanceID) {
			return &ProtocolError{"rate_limited", 429}
		}
		p, e = verifyProof(r, issuer+r.URL.Path, time.Now().UTC())
		if e != nil {
			return e
		}
		active, e := ActiveKey(s.DB, client, p.JKT)
		if e != nil {
			return e
		}
		if !active {
			return reject("invalid_dpop_proof")
		}
		_, cfg, e := ReadSettings(s.DB, "")
		if e != nil {
			return e
		}
		if !validNonce(p.Nonce, cfg, issuer, operation, client.InstanceID, p.JKT, time.Now().UTC()) {
			challenge = nonce(cfg, issuer, operation, client.InstanceID, p.JKT, time.Now().UTC())
			return reject("use_dpop_nonce")
		}
		if tokenEndpoint {
			grant, err := s.Identity.AuthenticateSource(ctx, r.PostForm.Get("subject_token"), client.ID)
			if err != nil {
				return err
			}
			if !guard.allowGrant(grant, r.PostForm.Get("audience")) {
				return &ProtocolError{"rate_limited", 429}
			}
			return nil
		}
		_, e = verifyHistorical(cfg, issuer, r.PostForm.Get("token"))
		return e
	})
	if err != nil {
		if challenge != "" {
			w.Header().Set("DPoP-Nonce", challenge)
		}
		protocolFailure(w, err)
		return true
	}
	// The read connection is released before the independent replay COMMIT.
	if err = guard.Consume(r.Context(), db, issuer, operation, p); err != nil {
		protocolFailure(w, err)
		return true
	}
	var result any
	err = run(r.Context(), client.ID, true, func(s *Service, ctx context.Context) error {
		if e := guard.CheckReady(s.DB, issuer); e != nil {
			return e
		}
		current, ok := clientByID(s.Identity.Clients(), client.ID)
		if !ok || current.InstanceID != client.InstanceID || current.CredentialGeneration != client.CredentialGeneration || current.Generation != client.Generation || current.ClientSecretHash != client.ClientSecretHash {
			return &ProtocolError{"invalid_client", 401}
		}
		_, cfg, e := ReadSettings(s.DB, "SHARE")
		if e != nil {
			return e
		}
		active, e := ActiveKey(s.DB, current, p.JKT)
		if e != nil {
			return e
		}
		if !active || !proofTimeValid(p, time.Now().UTC()) {
			return reject("invalid_dpop_proof")
		}

		if !validNonce(p.Nonce, cfg, issuer, operation, current.InstanceID, p.JKT, time.Now().UTC()) {
			return reject("invalid_dpop_proof")
		}
		if tokenEndpoint {
			result, e = s.Exchange(ctx, current, r.PostForm.Get("subject_token"), r.PostForm.Get("audience"), scopes, p.JKT)
		} else {
			result, e = s.Revoke(ctx, current, r.PostForm.Get("token"), r.PostForm.Get("delegation_audience"))
		}
		return e
	})
	if err != nil {
		protocolFailure(w, err)
	} else {
		respond(w, 200, result)
	}
	return true
}
