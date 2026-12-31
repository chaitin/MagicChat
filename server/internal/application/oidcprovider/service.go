// Package oidcprovider is MagicChat's OpenID Provider. External identity-provider
// consumption remains in externalauth; document ACLs remain in MagicDoc.
package oidcprovider

import (
	"app/internal/application/servicedelegation"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"time"

	"app/internal/config"
	"app/internal/store"

	"github.com/go-jose/go-jose/v3"
	"github.com/ory/fosite"
	"github.com/ory/fosite/compose"
	"github.com/ory/fosite/handler/openid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const Audience = "magicchat-integrations"

type Service struct {
	delegationEnabled bool
	delegationReplay  *servicedelegation.ReplayGuard
	Storage           *Storage
	OAuth             fosite.OAuth2Provider
	Config            *config.OIDCConfig
	secret            []byte
	renewalLimits     sync.Map
}

func newProvider(db *gorm.DB, cfg *config.OIDCConfig) (*Service, error) {
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	secret, _ := hex.DecodeString(cfg.TokenSecret)
	s := &Service{Storage: &Storage{DB: db, Config: cfg}, Config: cfg, secret: secret}
	fc := &fosite.Config{GlobalSecret: secret, IDTokenIssuer: cfg.Issuer, TokenURL: cfg.Issuer + "/oidc/token", AccessTokenLifespan: 5 * time.Minute, AuthorizeCodeLifespan: time.Minute, IDTokenLifespan: 5 * time.Minute, RefreshTokenLifespan: 24 * time.Hour, RefreshTokenScopes: []string{}, EnforcePKCE: true, ScopeStrategy: fosite.ExactScopeStrategy, SendDebugMessagesToClients: false}
	// Operators may register HTTP callbacks. Fosite must allow their exact URLs
	// when issuing codes; Authorize also checks the requesting client's own list.
	fc.RedirectSecureChecker = func(_ context.Context, target *url.URL) bool {
		if target == nil {
			return false
		}
		for _, client := range cfg.Clients {
			for _, raw := range client.RedirectURIs {
				registered, err := url.Parse(raw)
				if err == nil && registered.String() == target.String() {
					return true
				}
			}
		}
		return false
	}
	signer := newSigningKeyRing(cfg)
	s.OAuth = compose.Compose(fc, s.Storage, &compose.CommonStrategy{CoreStrategy: compose.NewOAuth2HMACStrategy(fc), OpenIDConnectTokenStrategy: &openid.DefaultStrategy{Signer: signer, Config: fc}, Signer: signer}, compose.OAuth2AuthorizeExplicitFactory, compose.OAuth2ClientCredentialsGrantFactory, compose.OAuth2RefreshTokenGrantFactory, compose.OpenIDConnectExplicitFactory, compose.OpenIDConnectRefreshFactory, compose.OAuth2TokenIntrospectionFactory, compose.OAuth2TokenRevocationFactory, compose.OAuth2PKCEFactory)
	return s, nil
}
func New(db *gorm.DB, cfg *config.OIDCConfig) (*Service, error) {
	s, err := newProvider(db, cfg)
	if err != nil {
		return nil, err
	}
	if err := s.Storage.ReconcileApprovals(context.Background()); err != nil {
		return nil, err
	}
	return s, nil
}
func (s *Service) SID(client, parent string) string {
	m := hmac.New(sha256.New, s.secret)
	reg, _ := s.Storage.Registration(client)
	m.Write([]byte(fmt.Sprintf("sid\x00%s\x00%s\x00%d", client, parent, reg.Generation)))
	return hex.EncodeToString(m.Sum(nil))
}
func securityHeaders(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Pragma", "no-cache")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; form-action 'self'")
}
func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
func fail(w http.ResponseWriter, status int, code string) {
	payload := map[string]string{"error": code}
	if id := w.Header().Get("X-Request-ID"); id != "" {
		payload["code"] = code
		payload["request_id"] = id
	}
	writeJSON(w, status, payload)
}
func (s *Service) Discovery(w http.ResponseWriter, r *http.Request) {
	securityHeaders(w)
	writeJSON(w, 200, map[string]any{"issuer": s.Config.Issuer, "authorization_endpoint": s.Config.Issuer + "/oidc/authorize", "token_endpoint": s.Config.Issuer + "/oidc/token", "jwks_uri": s.Config.Issuer + "/oidc/jwks", "userinfo_endpoint": s.Config.Issuer + "/oidc/userinfo", "revocation_endpoint": s.Config.Issuer + "/oidc/revoke", "end_session_endpoint": s.Config.Issuer + "/oidc/logout", "response_types_supported": []string{"code"}, "response_modes_supported": []string{"query"}, "grant_types_supported": []string{"authorization_code", "refresh_token", "client_credentials", servicedelegation.ExchangeGrant}, "access_token_signing_alg_values_supported": []string{"RS256"}, "dpop_signing_alg_values_supported": []string{"ES256"}, "magicchat_delegation": delegationDiscovery(s.Config.Issuer), "subject_types_supported": []string{"public"}, "id_token_signing_alg_values_supported": []string{"RS256"}, "token_endpoint_auth_methods_supported": []string{"client_secret_basic"}, "revocation_endpoint_auth_methods_supported": []string{"client_secret_basic"}, "code_challenge_methods_supported": []string{"S256"}, "scopes_supported": []string{"openid", "profile", "email", "directory.users.read", "directory.groups.read", "messages.documents.send", "identity.sessions.check", "directory.memberships.check", "directory.projects.check", "directory.relationships.check", "messages.notifications.send", "notifications.events.send"}, "claims_supported": []string{"iss", "sub", "aud", "exp", "iat", "auth_time", "nonce", "sid", "name", "picture", "email"}, "backchannel_logout_supported": true, "backchannel_logout_session_supported": true})
}
func (s *Service) JWKS(w http.ResponseWriter, r *http.Request) {
	securityHeaders(w)
	q, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil || len(q) > 1 || len(q["purpose"]) > 1 || (len(q) > 0 && len(q["purpose"]) != 1) || (q.Has("purpose") && q.Get("purpose") != "oidc" && q.Get("purpose") != "delegation") {
		fail(w, 400, "invalid_request")
		return
	}
	if q.Get("purpose") == "delegation" {
		_, cfg, err := servicedelegation.ReadSettings(s.Storage.db(r.Context()), "")
		if err != nil {
			fail(w, 500, "server_error")
			return
		}
		keys := []jose.JSONWebKey{}
		for _, k := range cfg.SigningKeys {
			keys = append(keys, k.Public())
		}
		writeJSON(w, 200, jose.JSONWebKeySet{Keys: keys})
		return
	}
	keys := []jose.JSONWebKey{}
	for _, k := range s.Config.SigningKeys {
		keys = append(keys, k.Public())
	}
	writeJSON(w, 200, jose.JSONWebKeySet{Keys: keys})
}

// Atomic buffers the HTTP response until commit. The registered client row lock
// serializes code use and refresh rotation across replicas, including replay revocation.
func (s *Service) Atomic(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		securityHeaders(w)
		r.Body = http.MaxBytesReader(w, r.Body, 32<<10)
		if e := r.ParseForm(); e != nil {
			fail(w, 400, "invalid_request")
			return
		}
		for _, v := range r.Form {
			if len(v) != 1 {
				fail(w, 400, "invalid_request")
				return
			}
		}
		id := r.Form.Get("client_id")
		if r.URL.Path == "/oidc/token" || r.URL.Path == "/oidc/revoke" {
			id, _ = basicClientID(r)
		}
		if id == "" {
			id = "provider"
		}
		rec := httptest.NewRecorder()
		err := s.Storage.db(r.Context()).Transaction(func(tx *gorm.DB) error {
			// Unknown clients must not create unbounded lock rows.
			if _, ok := s.Storage.Registration(id); !ok {
				id = "provider"
			}
			if e := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&store.OIDCClientLock{ID: id}).Error; e != nil {
				return e
			}
			var lock store.OIDCClientLock
			if e := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&lock, "id = ?", id).Error; e != nil {
				return e
			}
			ctx := context.WithValue(r.Context(), transactionKey{}, tx)
			if r.URL.Path == "/oidc/token" || r.URL.Path == "/oidc/revoke" {
				ctx = context.WithValue(ctx, clientKey{}, id)
			}
			next(rec, r.WithContext(ctx))
			return nil
		})
		if err != nil {
			fail(w, 500, "server_error")
			return
		}
		for k, v := range rec.Header() {
			w.Header()[k] = v
		}
		w.WriteHeader(rec.Code)
		_, _ = w.Write(rec.Body.Bytes())
	}
}

// OAuth Basic credentials are form-urlencoded before base64 encoding (RFC 6749).
func basicClientID(r *http.Request) (string, bool) {
	rawID, rawSecret, ok := r.BasicAuth()
	if !ok {
		return "", false
	}
	id, err := url.QueryUnescape(rawID)
	secret, secretErr := url.QueryUnescape(rawSecret)
	return id, err == nil && secretErr == nil && id != "" && secret != ""
}

func validClientAuthentication(r *http.Request) bool {
	id, ok := basicClientID(r)
	if !ok || len(r.Header.Values("Authorization")) != 1 || r.URL.RawQuery != "" {
		return false
	}
	for _, key := range []string{"client_secret", "client_assertion", "client_assertion_type"} {
		if _, present := r.PostForm[key]; present {
			return false
		}
	}
	return r.PostForm.Get("client_id") == "" || r.PostForm.Get("client_id") == id
}

func (s *Service) Token(w http.ResponseWriter, r *http.Request) {
	if len(r.Header.Values("DPoP")) > 0 {
		fail(w, 400, "invalid_dpop_proof")
		return
	}
	if r.Method != "POST" || !strings.HasPrefix(r.Header.Get("Content-Type"), "application/x-www-form-urlencoded") {
		fail(w, 400, "invalid_request")
		return
	}
	if !validClientAuthentication(r) {
		w.Header().Set("WWW-Authenticate", `Basic realm="oidc"`)
		fail(w, 401, "invalid_client")
		return
	}
	// Intentional replay revocations from NewAccessRequest must commit even
	// when the request is rejected. Stage
	// its PKCE consumption instead of rolling back all request-phase mutations.
	pendingPKCE := []string{}
	ctx := context.WithValue(r.Context(), pendingPKCEKey{}, &pendingPKCE)
	req, e := s.OAuth.NewAccessRequest(ctx, r, newSession())
	if e != nil {
		s.OAuth.WriteAccessError(ctx, w, req, e)
		return
	}
	req.GetSession().(*Session).IDTokenHeaders().Add("kid", s.Config.SigningKeys[0].KeyID)
	reg, _ := s.Storage.Registration(req.GetClient().GetID())
	allowed := reg.Scopes
	if req.GetGrantTypes().ExactOne("client_credentials") {
		allowed = reg.ServiceScopes
		req.GetSession().(*Session).Generation = reg.Generation
		for _, scope := range req.GetRequestedScopes() {
			if !contains(allowed, scope) {
				s.OAuth.WriteAccessError(ctx, w, req, fosite.ErrInvalidScope)
				return
			}
			req.GrantScope(scope)
		}
		req.GrantAudience(Audience)
		req.GetSession().(*Session).IDTokenHeaders().Add("kid", s.Config.SigningKeys[0].KeyID)
	}
	for _, scope := range req.GetGrantedScopes() {
		if !contains(allowed, scope) {
			s.OAuth.WriteAccessError(ctx, w, req, fosite.ErrInvalidScope)
			return
		}
	}
	// Commit PKCE consumption together with code consumption and token creation.
	// A response failure restores all three without undoing replay protection.
	db := s.Storage.db(ctx)
	if db.SavePoint("oidc_issue").Error != nil {
		fail(w, 500, "server_error")
		return
	}
	for _, signature := range pendingPKCE {
		if err := s.Storage.remove(ctx, "pkce", signature); err != nil {
			_ = db.RollbackTo("oidc_issue").Error
			s.OAuth.WriteAccessError(ctx, w, req, fosite.ErrServerError.WithWrap(err))
			return
		}
	}
	resp, e := s.OAuth.NewAccessResponse(ctx, req)
	if e != nil {
		_ = db.RollbackTo("oidc_issue").Error
		s.OAuth.WriteAccessError(ctx, w, req, e)
		return
	}
	s.OAuth.WriteAccessResponse(ctx, w, req, resp)
}
func (s *Service) Revoke(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" || !strings.HasPrefix(r.Header.Get("Content-Type"), "application/x-www-form-urlencoded") {
		fail(w, 400, "invalid_request")
		return
	}
	if !validClientAuthentication(r) {
		w.Header().Set("WWW-Authenticate", `Basic realm="oidc"`)
		fail(w, 401, "invalid_client")
		return
	}
	e := s.OAuth.NewRevocationRequest(r.Context(), r)
	s.OAuth.WriteRevocationResponse(r.Context(), w, e)
}

func (s *Service) Authenticate(ctx context.Context, token string, scope string, user bool) (fosite.AccessRequester, error) {
	use, req, e := s.OAuth.IntrospectToken(ctx, token, fosite.AccessToken, newSession(), scope)
	var storageErr *providerStorageError
	if errors.As(e, &storageErr) {
		return nil, storageErr
	}
	if e != nil || use != fosite.AccessToken || req == nil || !req.GetGrantedAudience().Has(Audience) {
		return nil, fosite.ErrRequestUnauthorized
	}
	if user != (req.GetSession().GetSubject() != "") {
		return nil, fosite.ErrRequestUnauthorized
	}
	return req, nil
}
func bearer(r *http.Request) string {
	parts := strings.Split(r.Header.Get("Authorization"), " ")
	if len(parts) == 2 && parts[0] == "Bearer" {
		return parts[1]
	}
	return ""
}
func (s *Service) Userinfo(w http.ResponseWriter, r *http.Request) {
	securityHeaders(w)
	req, e := s.Authenticate(r.Context(), bearer(r), "openid", true)
	if e != nil {
		w.Header().Set("WWW-Authenticate", `Bearer error="invalid_token"`)
		fail(w, 401, "invalid_token")
		return
	}
	var user store.User
	if s.Storage.db(r.Context()).First(&user, "id = ?", req.GetSession().GetSubject()).Error != nil {
		fail(w, 401, "invalid_token")
		return
	}
	result := map[string]any{"sub": user.ID}
	if req.GetGrantedScopes().Has("profile") {
		result["name"] = user.Name
		if picture, err := url.Parse(user.Avatar); err == nil && user.Avatar != "" {
			result["picture"] = user.Avatar
			if !picture.IsAbs() {
				issuer, _ := url.Parse(s.Config.Issuer + "/")
				result["picture"] = issuer.ResolveReference(picture).String()
			}
		}
	}
	if req.GetGrantedScopes().Has("email") {
		result["email"] = user.Email
	}
	writeJSON(w, 200, result)
}

// Token calls use this buffer helper in tests as well as native bootstrap validation.
func decodeJSON(r *http.Request, v any) error {
	data, err := io.ReadAll(r.Body)
	if err != nil {
		return err
	}
	return servicedelegation.StrictJSON(data, v)
}
