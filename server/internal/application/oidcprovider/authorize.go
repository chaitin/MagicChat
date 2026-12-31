package oidcprovider

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/url"
	"time"

	"app/internal/application/servicedelegation"
	"app/internal/auth"
	"app/internal/store"

	"github.com/ory/fosite"
)

const nativeCookie = "__Host-oidc-native"
const loginCookie = "__Host-oidc-login"

func randomToken() string {
	var b [32]byte
	if _, e := rand.Read(b[:]); e != nil {
		panic(e)
	}
	return base64.RawURLEncoding.EncodeToString(b[:])
}
func cookie(w http.ResponseWriter, name, value string, ttl int) {
	http.SetCookie(w, &http.Cookie{Name: name, Value: value, Path: "/", Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode, MaxAge: ttl})
}
func (s *Service) validatedAuthorize(r *http.Request) (fosite.AuthorizeRequester, error) {
	req, e := s.OAuth.NewAuthorizeRequest(r.Context(), r)
	if e != nil {
		return req, e
	}
	reg, ok := s.Storage.Registration(req.GetClient().GetID())
	if !ok {
		return req, fosite.ErrInvalidClient
	}
	q := r.URL.Query()
	if !contains(reg.RedirectURIs, q.Get("redirect_uri")) || !req.GetResponseTypes().ExactOne("code") || q.Get("response_mode") != "" && q.Get("response_mode") != "query" || q.Get("request") != "" || q.Get("request_uri") != "" {
		return req, fosite.ErrInvalidRequest
	}
	challenge, e := base64.RawURLEncoding.DecodeString(q.Get("code_challenge"))
	if e != nil || len(challenge) != 32 || q.Get("code_challenge_method") != "S256" || len(q.Get("nonce")) < 8 || len(q.Get("state")) < 8 || !req.GetRequestedScopes().Has("openid") {
		return req, fosite.ErrInvalidRequest
	}
	for _, scope := range req.GetRequestedScopes() {
		if !contains(reg.Scopes, scope) {
			return req, fosite.ErrInvalidScope
		}
	}
	switch q.Get("prompt") {
	case "", "none", "login":
	default:
		return req, fosite.ErrInvalidRequest
	}
	return req, nil
}
func (s *Service) Authorize(w http.ResponseWriter, r *http.Request, parentID string) {
	s.authorize(w, r, parentID, nil)
}
func (s *Service) authorize(w http.ResponseWriter, r *http.Request, parentID string, reauthenticatedAfter *time.Time) {
	securityHeaders(w)
	// Reject an unregistered callback directly; never redirect an error to it.
	reg, registered := s.Storage.Registration(r.URL.Query().Get("client_id"))
	if !registered || !contains(reg.RedirectURIs, r.URL.Query().Get("redirect_uri")) {
		fail(w, 400, "invalid_request")
		return
	}
	req, e := s.validatedAuthorize(r)
	if e != nil {
		s.OAuth.WriteAuthorizeError(r.Context(), w, req, e)
		return
	}
	p, expiry, e := s.Storage.Parent(r.Context(), parentID, "")
	// Native cookies prove only one exact, host-validated RP transaction. They are
	// never accepted by the MagicChat account API or for another authorize request.
	if nc, err := r.Cookie(nativeCookie); err == nil {
		var record store.OIDCRecord
		db := s.Storage.db(r.Context())
		if err := db.First(&record, "kind = ? AND key = ? AND active = ? AND expires_at > ?", "native-cookie", auth.HashSessionToken(nc.Value), true, time.Now()).Error; err == nil && record.Payload == auth.HashSessionToken(r.URL.RawQuery) {
			if s.Storage.deactivate(r.Context(), "native-cookie", nc.Value) == nil {
				p, expiry, e = s.Storage.Parent(r.Context(), record.ParentID, record.Subject)
			}
		}
		cookie(w, nativeCookie, "", -1)
	}
	// Only Resume can prove a new authentication after its stored transaction
	// began. A native handoff proves possession of an existing login, not reauthentication.
	requestedAt := time.Now()
	if reauthenticatedAfter != nil {
		requestedAt = *reauthenticatedAfter
	}
	fresh := reauthenticatedAfter != nil && !p.CreatedAt.Before(*reauthenticatedAfter)
	needsLogin := e != nil
	if r.URL.Query().Get("prompt") == "login" && !fresh {
		needsLogin = true
	}
	if age := r.URL.Query().Get("max_age"); age != "" {
		n, err := time.ParseDuration(age + "s")
		if err != nil || n < 0 {
			s.OAuth.WriteAuthorizeError(r.Context(), w, req, fosite.ErrInvalidRequest)
			return
		}
		if p.CreatedAt.Add(n).Before(requestedAt) {
			needsLogin = true
		}
	}
	if needsLogin {
		if r.URL.Query().Get("prompt") == "none" {
			s.OAuth.WriteAuthorizeError(r.Context(), w, req, fosite.ErrLoginRequired)
			return
		}
		s.startLogin(w, r, req.GetClient().GetID(), r.URL.Query().Get("prompt") == "login" || r.URL.Query().Has("max_age"))
		return
	}
	sess := newSession()
	sess.Generation = reg.Generation
	sess.ParentID = p.ID
	sess.SID = s.SID(req.GetClient().GetID(), p.ID)
	sess.Subject = p.UserID
	sess.AbsoluteExpiry = time.Now().Add(24 * time.Hour)
	if expiry.Before(sess.AbsoluteExpiry) {
		sess.AbsoluteExpiry = expiry
	}
	sess.IDTokenClaims().Subject = p.UserID
	sess.IDTokenClaims().AuthTime = p.CreatedAt
	sess.IDTokenClaims().RequestedAt = requestedAt
	sess.IDTokenClaims().Extra = map[string]any{"sid": sess.SID}
	sess.IDTokenHeaders().Add("kid", s.Config.SigningKeys[0].KeyID)
	for _, scope := range req.GetRequestedScopes() {
		req.GrantScope(scope)
	}
	req.GrantAudience(Audience)
	db := s.Storage.db(r.Context())
	if db.SavePoint("oidc_authorize").Error != nil {
		fail(w, 500, "server_error")
		return
	}
	resp, e := s.OAuth.NewAuthorizeResponse(r.Context(), req, sess)
	if e != nil {
		_ = db.RollbackTo("oidc_authorize").Error
		s.OAuth.WriteAuthorizeError(r.Context(), w, req, e)
		return
	}
	if err := s.trackParent(r.Context(), req.GetClient().GetID(), p.ID, p.UserID); err != nil {
		_ = db.RollbackTo("oidc_authorize").Error
		fail(w, 500, "server_error")
		return
	}
	if s.delegationEnabled {
		err := s.delegation(r.Context()).Bind(servicedelegation.Grant{ClientID: reg.ID, Instance: reg.InstanceID, CredentialGeneration: reg.CredentialGeneration, GrantID: req.GetID(), Subject: p.UserID, ParentID: p.ID, Generation: reg.Generation, ExpiresAt: sess.AbsoluteExpiry})
		if err != nil {
			_ = db.RollbackTo("oidc_authorize").Error
			fail(w, 500, "server_error")
			return
		}
	}
	s.OAuth.WriteAuthorizeResponse(r.Context(), w, req, resp)
}

type loginTransaction struct {
	Query        string
	StartedAt    time.Time
	RequireFresh bool
}

func (s *Service) startLogin(w http.ResponseWriter, r *http.Request, client string, force bool) {
	token := randomToken()
	data, _ := json.Marshal(loginTransaction{Query: r.URL.RawQuery, StartedAt: time.Now(), RequireFresh: force})
	row := store.OIDCRecord{Kind: "login", Key: auth.HashSessionToken(token), ClientID: client, Active: true, ExpiresAt: time.Now().Add(5 * time.Minute), Payload: string(data)}
	if s.Storage.db(r.Context()).Create(&row).Error != nil {
		fail(w, 500, "server_error")
		return
	}
	cookie(w, loginCookie, token, 300)
	target := "/oidc/resume?request=" + url.QueryEscape(token)
	http.Redirect(w, r, "/login?oidc_return="+url.QueryEscape(target), http.StatusSeeOther)
}
func (s *Service) Resume(w http.ResponseWriter, r *http.Request, parentID string) {
	securityHeaders(w)
	token := r.URL.Query().Get("request")
	ck, e := r.Cookie(loginCookie)
	if e != nil || ck.Value != token || token == "" {
		fail(w, 400, "invalid_request")
		return
	}
	var row store.OIDCRecord
	if s.Storage.db(r.Context()).First(&row, "kind = ? AND key = ? AND active = ? AND expires_at > ?", "login", auth.HashSessionToken(token), true, time.Now()).Error != nil {
		fail(w, 400, "invalid_request")
		return
	}
	var txn loginTransaction
	if json.Unmarshal([]byte(row.Payload), &txn) != nil {
		fail(w, 500, "server_error")
		return
	}
	p, _, e := s.Storage.Parent(r.Context(), parentID, "")
	if e != nil || txn.RequireFresh && p.CreatedAt.Before(txn.StartedAt) {
		fail(w, 401, "login_required")
		return
	}
	if s.Storage.deactivate(r.Context(), "login", token) != nil {
		fail(w, 400, "invalid_request")
		return
	}
	cookie(w, loginCookie, "", -1)
	r.URL.RawQuery = txn.Query
	r.Form = nil
	_ = r.ParseForm()
	var reauthenticatedAfter *time.Time
	if txn.RequireFresh {
		reauthenticatedAfter = &txn.StartedAt
	}
	s.authorize(w, r, parentID, reauthenticatedAfter)
}

type BootstrapRequest struct {
	AuthorizeURL    string `json:"authorize_url"`
	ViewTransaction string `json:"view_transaction"`
}

func (s *Service) Bootstrap(w http.ResponseWriter, r *http.Request, parentID string) {
	securityHeaders(w)
	var input BootstrapRequest
	if decodeJSON(r, &input) != nil || input.ViewTransaction == "" || len(input.ViewTransaction) > 256 {
		fail(w, 400, "invalid_request")
		return
	}
	u, e := url.Parse(input.AuthorizeURL)
	if e != nil || u.Scheme+"://"+u.Host+safepath(u) != s.Config.Issuer+"/oidc/authorize" || u.User != nil || u.Fragment != "" {
		fail(w, 400, "invalid_request")
		return
	}
	check := r.Clone(r.Context())
	check.Method = "GET"
	check.URL = u
	check.Form = nil
	check.PostForm = nil
	req, e := s.validatedAuthorize(check)
	if e != nil {
		fail(w, 400, "invalid_request")
		return
	}
	p, _, e := s.Storage.Parent(r.Context(), parentID, "")
	if e != nil {
		fail(w, 401, "login_required")
		return
	}
	// Store the view transaction as a separate binding, never as identity input.
	data, _ := json.Marshal(map[string]string{"query": u.RawQuery, "view_transaction": input.ViewTransaction})
	token := randomToken()
	expires := time.Now().Add(30 * time.Second)
	if s.Storage.db(r.Context()).Create(&store.OIDCRecord{Kind: "bootstrap", Key: auth.HashSessionToken(token), ClientID: req.GetClient().GetID(), Subject: p.UserID, ParentID: p.ID, Active: true, ExpiresAt: expires, Payload: string(data)}).Error != nil {
		fail(w, 500, "server_error")
		return
	}
	writeJSON(w, 200, map[string]any{"code": token, "expires_at": expires, "consume_url": s.Config.Issuer + "/oidc/native-session"})
}
func safepath(u *url.URL) string { return u.EscapedPath() }
func (s *Service) NativeSession(w http.ResponseWriter, r *http.Request) {
	if origin := r.Header.Get("Origin"); origin != "" && origin != s.Config.Issuer {
		fail(w, 403, "invalid_request")
		return
	}
	if site := r.Header.Get("Sec-Fetch-Site"); site != "" && site != "same-origin" && site != "none" {
		fail(w, 403, "invalid_request")
		return
	}
	code := r.PostForm.Get("code")
	var row store.OIDCRecord
	if s.Storage.db(r.Context()).First(&row, "kind = ? AND key = ? AND active = ? AND expires_at > ?", "bootstrap", auth.HashSessionToken(code), true, time.Now()).Error != nil {
		fail(w, 400, "invalid_grant")
		return
	}
	var data map[string]string
	if json.Unmarshal([]byte(row.Payload), &data) != nil || data["view_transaction"] != r.PostForm.Get("view_transaction") {
		fail(w, 400, "invalid_grant")
		return
	}
	if _, _, e := s.Storage.Parent(r.Context(), row.ParentID, row.Subject); e != nil {
		fail(w, 400, "invalid_grant")
		return
	}
	if s.Storage.deactivate(r.Context(), "bootstrap", code) != nil {
		fail(w, 400, "invalid_grant")
		return
	}
	token := randomToken()
	row.Kind = "native-cookie"
	row.Key = auth.HashSessionToken(token)
	row.Payload = auth.HashSessionToken(data["query"])
	if s.Storage.db(r.Context()).Create(&row).Error != nil {
		fail(w, 500, "server_error")
		return
	}
	cookie(w, nativeCookie, token, 30)
	http.Redirect(w, r, s.Config.Issuer+"/oidc/authorize?"+data["query"], http.StatusSeeOther)
}

// RegisterParent records trusted backend scope without establishing an RP session.
func (s *Service) RegisterParent(ctx context.Context, clientID, parentID, subject string) (string, error) {
	reg, ok := s.Storage.Registration(clientID)
	if !ok {
		return "", fosite.ErrInvalidClient
	}
	p, expiry, e := s.Storage.Parent(ctx, parentID, subject)
	if e != nil {
		return "", e
	}
	sid := s.SID(clientID, p.ID)
	payload, _ := json.Marshal(parentRegistration{SID: sid, Backchannel: reg.BackchannelLogoutURI})
	row := store.OIDCRecord{Kind: "parent", Key: auth.HashSessionToken(sid), ClientID: clientID, Subject: p.UserID, ParentID: p.ID, Active: true, ExpiresAt: expiry, Payload: string(payload)}
	e = s.Storage.db(ctx).Where("kind = ? AND key = ?", row.Kind, row.Key).Assign(row).FirstOrCreate(&row).Error
	return sid, e
}

// NativeCode consumes a transaction-bound bootstrap without placing the issuer's
// login cookie in a native HTTP cookie jar. Only an authorization code is returned;
// the RP still proves possession of its PKCE verifier and confidential client.
func (s *Service) NativeCode(w http.ResponseWriter, r *http.Request) {
	securityHeaders(w)
	if r.Header.Get("Origin") != "" || r.Header.Get("Sec-Fetch-Site") != "" {
		fail(w, 403, "backend_only")
		return
	}
	var row store.OIDCRecord
	code := r.PostForm.Get("code")
	if code == "" || s.Storage.db(r.Context()).First(&row, "kind=? AND key=? AND active=? AND expires_at>?", "bootstrap", auth.HashSessionToken(code), true, time.Now()).Error != nil {
		fail(w, 400, "invalid_grant")
		return
	}
	var data map[string]string
	if json.Unmarshal([]byte(row.Payload), &data) != nil || data["view_transaction"] != r.PostForm.Get("view_transaction") {
		fail(w, 400, "invalid_grant")
		return
	}
	if _, _, err := s.Storage.Parent(r.Context(), row.ParentID, row.Subject); err != nil {
		fail(w, 400, "invalid_grant")
		return
	}
	if s.Storage.deactivate(r.Context(), "bootstrap", code) != nil {
		fail(w, 400, "invalid_grant")
		return
	}
	u, _ := url.Parse(s.Config.Issuer + "/oidc/authorize?" + data["query"])
	request := r.Clone(r.Context())
	request.Method = "GET"
	request.URL = u
	request.Form = nil
	request.PostForm = nil
	request.Header = request.Header.Clone()
	request.Header.Del("Cookie")
	// Force silent reuse of the bound existing login; never start a browser login.
	capture := &nativeAuthorizeResponse{header: make(http.Header)}
	s.Authorize(capture, request, row.ParentID)
	callback, err := url.Parse(capture.header.Get("Location"))
	if err != nil || capture.status != http.StatusSeeOther && capture.status != http.StatusFound || callback.Query().Get("code") == "" || callback.Query().Get("state") != u.Query().Get("state") {
		fail(w, 400, "invalid_grant")
		return
	}
	writeJSON(w, 200, map[string]string{"code": callback.Query().Get("code"), "state": callback.Query().Get("state")})
}

type nativeAuthorizeResponse struct {
	header http.Header
	status int
}

func (w *nativeAuthorizeResponse) Header() http.Header    { return w.header }
func (w *nativeAuthorizeResponse) WriteHeader(status int) { w.status = status }
func (w *nativeAuthorizeResponse) Write(p []byte) (int, error) {
	if w.status == 0 {
		w.status = 200
	}
	return len(p), nil
}
