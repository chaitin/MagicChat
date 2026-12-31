package oidcprovider

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html/template"
	"net/http"
	"net/url"
	"strings"
	"time"

	"app/internal/auth"
	"app/internal/store"

	jwtv5 "github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"github.com/ory/fosite"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const logoutCookie = "__Host-oidc-logout"

var logoutPage = template.Must(template.New("logout").Parse(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>退出登录</title><h1>退出 MagicChat 登录</h1><p>此设备登录及其关联文档会话将结束。</p><form method="post" action="/oidc/logout"><input type="hidden" name="id_token_hint" value="{{.Hint}}"><input type="hidden" name="post_logout_redirect_uri" value="{{.Redirect}}"><input type="hidden" name="state" value="{{.State}}"><input type="hidden" name="csrf" value="{{.CSRF}}"><button type="submit">确认退出</button></form></html>`))

func (s *Service) Logout(w http.ResponseWriter, r *http.Request, parentID string) {
	securityHeaders(w)
	claims := jwtv5.MapClaims{}
	// Expired ID tokens remain valid logout hints, but must have a valid OP signature.
	_, e := jwtv5.ParseWithClaims(r.Form.Get("id_token_hint"), claims, func(t *jwtv5.Token) (any, error) {
		for _, k := range s.Config.SigningKeys {
			if k.KeyID == t.Header["kid"] {
				return k.Public().Key, nil
			}
		}
		return nil, fmt.Errorf("unknown signing key")
	}, jwtv5.WithValidMethods([]string{"RS256"}), jwtv5.WithoutClaimsValidation())
	issuer, _ := claims.GetIssuer()
	sub, _ := claims.GetSubject()
	audiences, _ := claims.GetAudience()
	sid, _ := claims["sid"].(string)
	if e != nil || issuer != s.Config.Issuer || len(audiences) != 1 || sub == "" || sid == "" {
		fail(w, 400, "invalid_request")
		return
	}
	reg, ok := s.Storage.Registration(audiences[0])
	if !ok {
		fail(w, 400, "invalid_request")
		return
	}
	redirect := r.Form.Get("post_logout_redirect_uri")
	if redirect != "" && !contains(reg.PostLogoutRedirectURIs, redirect) {
		fail(w, 400, "invalid_request")
		return
	}
	p, _, e := s.Storage.Parent(r.Context(), parentID, sub)
	if e != nil || s.SID(reg.ID, p.ID) != sid {
		fail(w, 401, "login_required")
		return
	}
	if r.Method == "GET" {
		// Keep the browser's same-origin POST Origin while withholding logout query
		// parameters from cross-origin callbacks. The rest of the OP stays no-referrer.
		w.Header().Set("Referrer-Policy", "same-origin")
		policy := "default-src 'none'; frame-ancestors 'none'; form-action 'self'"
		if redirect != "" {
			target, _ := url.Parse(redirect) // exact registration was verified above
			origin := target.Scheme + "://" + target.Host
			if strings.ContainsAny(origin, " \t\r\n;'\"") {
				fail(w, 400, "invalid_request")
				return
			}
			// Chromium checks form-action on the 303 destination too. Only this
			// request's registered callback origin is allowed, not every client origin.
			policy += " " + origin
		}
		w.Header().Set("Content-Security-Policy", policy)
		token := randomToken()
		cookie(w, logoutCookie, token, 300)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		// Bind the confirmation token to this exact logout request and parent login.
		payload, _ := json.Marshal(map[string]string{"hint": r.Form.Get("id_token_hint"), "redirect": redirect, "state": r.Form.Get("state")})
		if s.Storage.db(r.Context()).Create(&store.OIDCRecord{Kind: "logout-csrf", Key: auth.HashSessionToken(token), ClientID: reg.ID, ParentID: p.ID, Active: true, ExpiresAt: time.Now().Add(5 * time.Minute), Payload: auth.HashSessionToken(string(payload))}).Error != nil {
			fail(w, 500, "server_error")
			return
		}
		_ = logoutPage.Execute(w, map[string]string{"Hint": r.Form.Get("id_token_hint"), "Redirect": redirect, "State": r.Form.Get("state"), "CSRF": token})
		return
	}
	ck, e := r.Cookie(logoutCookie)
	if e != nil || ck.Value != r.PostForm.Get("csrf") || r.Header.Get("Origin") != s.Config.Issuer {
		fail(w, 403, "invalid_request")
		return
	}
	payload, _ := json.Marshal(map[string]string{"hint": r.Form.Get("id_token_hint"), "redirect": redirect, "state": r.Form.Get("state")})
	var row store.OIDCRecord
	if s.Storage.db(r.Context()).First(&row, "kind = ? AND key = ? AND active = ? AND expires_at > ? AND parent_id = ? AND payload = ?", "logout-csrf", auth.HashSessionToken(ck.Value), true, time.Now(), p.ID, auth.HashSessionToken(string(payload))).Error != nil || s.Storage.deactivate(r.Context(), "logout-csrf", ck.Value) != nil {
		fail(w, 403, "invalid_request")
		return
	}
	if s.Storage.db(r.Context()).Delete(&store.UserSession{}, "id = ?", p.ID).Error != nil {
		fail(w, 500, "server_error")
		return
	}
	cookie(w, logoutCookie, "", -1)
	http.SetCookie(w, &http.Cookie{Name: "user_session", Path: "/", Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode, MaxAge: -1})
	if redirect != "" {
		u, _ := url.Parse(redirect)
		q := u.Query()
		if state := r.Form.Get("state"); state != "" {
			q.Set("state", state)
		}
		u.RawQuery = q.Encode()
		http.Redirect(w, r, u.String(), http.StatusSeeOther)
		return
	}
	writeJSON(w, 200, map[string]bool{"success": true})
}

type parentRegistration struct {
	SID         string `json:"sid"`
	Backchannel string `json:"backchannel"`
}

func (s *Service) trackParent(ctx context.Context, clientID, parentID, subject string) error {
	_, e := s.RegisterParent(ctx, clientID, parentID, subject)
	return e
}

// RunLogoutWorker accelerates revocation; live sessions/check is authoritative
// even if notifications cannot be delivered. Multiple workers claim each attempt.
func (s *Service) RunLogoutWorker(ctx context.Context) {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.SweepLogout(ctx)
		}
	}
}
func (s *Service) SweepLogout(ctx context.Context) {
	if err := s.Storage.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error { return s.queueInvalidParents(context.WithValue(ctx, transactionKey{}, tx)) }); err == nil {
		s.deliverLogout(ctx)
	}
}

// Only the database revocation decisions belong inside the configuration lock.
// Network delivery runs after commit so a slow RP cannot block configuration.
func (s *Service) queueInvalidParents(ctx context.Context) error {
	var parents []store.OIDCRecord
	// A cursor visits every registration, including parents beyond the first batch.
	cursor := ""
	for {
		if err := s.Storage.db(ctx).Where("kind = ? AND active = ? AND key > ?", "parent", true, cursor).Order("key").Limit(100).Find(&parents).Error; err != nil {
			return err
		}
		if len(parents) == 0 {
			break
		}
		for _, p := range parents {
			cursor = p.Key
			_, expiry, e := s.Storage.Parent(ctx, p.ParentID, p.Subject)
			if e != nil && !errors.Is(e, fosite.ErrLoginRequired) {
				continue
			}
			_, approved := s.Storage.Registration(p.ClientID)
			if e == nil && approved && expiry.After(time.Now()) {
				continue
			}
			var data parentRegistration
			if json.Unmarshal([]byte(p.Payload), &data) != nil {
				continue
			}
			pending := store.OIDCRecord{Kind: "logout-notice", Key: p.Key, ClientID: p.ClientID, ParentID: p.ParentID, Subject: p.Subject, Active: true, ExpiresAt: time.Now().Add(24 * time.Hour), Payload: p.Payload}
			if err := s.Storage.db(ctx).Clauses(clause.OnConflict{DoNothing: true}).Create(&pending).Error; err != nil {
				return err
			}
			if err := s.Storage.db(ctx).Model(&p).Update("active", false).Error; err != nil {
				return err
			}
		}
		if len(parents) < 100 {
			break
		}
	}
	return nil
}

func (s *Service) deliverLogout(ctx context.Context) {
	var jobs []store.OIDCRecord
	if s.Storage.DB.WithContext(ctx).Where("kind = ? AND active = ? AND expires_at > ? AND available_at <= ?", "logout-notice", true, time.Now(), time.Now()).Limit(100).Find(&jobs).Error != nil {
		return
	}
	client := &http.Client{Timeout: 3 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	for _, j := range jobs {
		if ctx.Err() != nil {
			return
		}
		var p parentRegistration
		if json.Unmarshal([]byte(j.Payload), &p) != nil {
			continue
		}
		// Claim via a short lease. A crashed worker leaves the attempt retryable; valid
		// parent checks never depend on this best-effort delivery queue.
		claim := s.Storage.DB.WithContext(ctx).Model(&store.OIDCRecord{}).Where("kind = ? AND key = ? AND active = ? AND available_at <= ?", "logout-notice", j.Key, true, time.Now()).Update("available_at", time.Now().Add(10*time.Second))
		if claim.Error != nil || claim.RowsAffected != 1 {
			continue
		}
		if p.Backchannel == "" {
			_ = s.Storage.DB.WithContext(ctx).Model(&store.OIDCRecord{}).Where("kind = ? AND key = ?", "logout-notice", j.Key).Update("active", false).Error
			continue
		}
		now := time.Now()
		t := jwtv5.NewWithClaims(jwtv5.SigningMethodRS256, jwtv5.MapClaims{"iss": s.Config.Issuer, "aud": j.ClientID, "sub": j.Subject, "sid": p.SID, "iat": now.Unix(), "exp": now.Add(5 * time.Minute).Unix(), "jti": uuid.NewString(), "events": map[string]any{"http://schemas.openid.net/event/backchannel-logout": map[string]any{}}})
		t.Header["kid"] = s.Config.SigningKeys[0].KeyID
		token, e := t.SignedString(s.Config.SigningKeys[0].Key)
		if e != nil {
			continue
		}
		req, e := http.NewRequestWithContext(ctx, "POST", p.Backchannel, strings.NewReader(url.Values{"logout_token": []string{token}}.Encode()))
		if e != nil {
			continue
		}
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		resp, e := client.Do(req)
		ok := e == nil && resp.StatusCode >= 200 && resp.StatusCode < 300
		if resp != nil {
			_ = resp.Body.Close()
		}
		if ok {
			_ = s.Storage.DB.WithContext(ctx).Model(&store.OIDCRecord{}).Where("kind = ? AND key = ?", "logout-notice", j.Key).Update("active", false).Error
		}
	}
}
