package oidcprovider

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"strings"
	"sync"
	"testing"
	"time"

	"app/internal/config"
	"app/internal/store"
)

// This opt-in test drives a real Chromium form submission, including the browser's
// Origin generation and CSP enforcement. Run with OIDC_BROWSER_TEST=1 and agent-browser installed.
func TestBrowserLogoutConfirmation(t *testing.T) {
	if os.Getenv("OIDC_BROWSER_TEST") != "1" {
		t.Skip("set OIDC_BROWSER_TEST=1 to run real browser regression")
	}
	if _, err := exec.LookPath("agent-browser"); err != nil {
		t.Fatal(err)
	}
	for _, mode := range []string{"same_origin", "cross_origin_https", "cross_origin_http"} {
		t.Run(mode, func(t *testing.T) {
			crossOrigin := mode != "same_origin"
			f := setup(t)
			var mu sync.Mutex
			var postedOrigin, postedReferer, callbackState, callbackReferer string
			var postStatus int
			callback := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/bye" {
					http.NotFound(w, r)
					return
				}
				mu.Lock()
				callbackState = r.URL.Query().Get("state")
				callbackReferer = r.Referer()
				mu.Unlock()
				_, _ = w.Write([]byte("LOGOUT_CALLBACK_OK"))
			})
			newRP := httptest.NewTLSServer
			if mode == "cross_origin_http" {
				newRP = httptest.NewServer
			}
			rp := newRP(callback)
			defer rp.Close()
			mux := http.NewServeMux()
			server := httptest.NewTLSServer(mux)
			defer server.Close()
			cfg := *f.s.Config
			cfg.Issuer = server.URL
			cfg.Clients = append([]config.OIDCClient(nil), cfg.Clients...)
			destination := server.URL + "/bye"
			if crossOrigin {
				destination = rp.URL + "/bye"
			}
			cfg.Clients[0].PostLogoutRedirectURIs = []string{destination}
			s, err := New(f.db, &cfg)
			if err != nil {
				t.Fatal(err)
			}
			f.s = s
			credentials := f.exchange(t, f.code(t))
			hint := credentials["id_token"].(string)
			state := "browser logout & state + 中文"
			mux.Handle("/bye", callback)
			mux.HandleFunc("/start", func(w http.ResponseWriter, r *http.Request) {
				http.SetCookie(w, &http.Cookie{Name: "user_session", Value: "browser-test-parent", Path: "/", Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode})
				q := url.Values{"id_token_hint": {hint}, "post_logout_redirect_uri": {destination}, "state": {state}}
				http.Redirect(w, r, "/oidc/logout?"+q.Encode(), http.StatusSeeOther)
			})
			mux.HandleFunc("/oidc/logout", func(w http.ResponseWriter, r *http.Request) {
				id := ""
				if ck, err := r.Cookie("user_session"); err == nil && ck.Value == "browser-test-parent" {
					id = f.parent.ID
				}
				rec := httptest.NewRecorder()
				s.Atomic(func(w http.ResponseWriter, r *http.Request) { s.Logout(w, r, id) })(rec, r)
				if r.Method == "POST" {
					mu.Lock()
					postedOrigin = r.Header.Get("Origin")
					postedReferer = r.Referer()
					postStatus = rec.Code
					mu.Unlock()
				}
				for key, values := range rec.Header() {
					w.Header()[key] = values
				}
				w.WriteHeader(rec.Code)
				_, _ = w.Write(rec.Body.Bytes())
			})
			base, err := exec.Command("agent-browser", "session", "id", "--scope", "worktree", "--prefix", "oidc-logout").Output()
			if err != nil {
				t.Fatal(err)
			}
			session := fmt.Sprintf("%s-%d", strings.TrimSpace(string(base)), time.Now().UnixNano())
			run := func(args ...string) string {
				t.Helper()
				ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
				defer cancel()
				argv := append([]string{"--session", session, "--ignore-https-errors"}, args...)
				out, err := exec.CommandContext(ctx, "agent-browser", argv...).CombinedOutput()
				if err != nil {
					t.Fatalf("browser %v failed: %v %s", args, err, out)
				}
				return string(out)
			}
			defer func() {
				ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
				defer cancel()
				_ = exec.CommandContext(ctx, "agent-browser", "--session", session, "close").Run()
			}()
			run("open", server.URL+"/start")
			run("wait", "--text", "确认退出")
			var count int64
			if err := f.db.Model(&store.UserSession{}).Where("id = ?", f.parent.ID).Count(&count).Error; err != nil || count != 1 {
				t.Fatal("GET revoked parent login", err)
			}
			t.Cleanup(func() {
				if t.Failed() {
					mu.Lock()
					defer mu.Unlock()
					t.Logf("browser POST Origin=%q status=%d callback state=%q", postedOrigin, postStatus, callbackState)
				}
			})
			run("find", "role", "button", "click", "--name", "确认退出")
			run("wait", "--text", "LOGOUT_CALLBACK_OK")
			finalURL, err := url.Parse(strings.TrimSpace(run("get", "url")))
			if err != nil {
				t.Fatal(err)
			}
			callbackURL, _ := url.Parse(destination)
			if finalURL.Scheme != callbackURL.Scheme || finalURL.Host != callbackURL.Host || finalURL.Path != callbackURL.Path || finalURL.Query().Get("state") != state {
				t.Fatalf("callback navigation=%s", finalURL)
			}
			mu.Lock()
			origin, referer, status, gotState, gotCallbackReferer := postedOrigin, postedReferer, postStatus, callbackState, callbackReferer
			mu.Unlock()
			if origin != server.URL || status != 303 {
				t.Fatalf("confirmation POST origin=%q status=%d", origin, status)
			}
			if !strings.HasPrefix(referer, server.URL+"/oidc/logout?") {
				t.Fatalf("confirmation lost same-origin referer: %q", referer)
			}
			if gotState != state {
				t.Fatalf("callback state=%q want=%q", gotState, state)
			}
			if crossOrigin && gotCallbackReferer != "" {
				t.Fatal("cross-origin callback received logout page referer")
			}
			if err := f.db.Model(&store.UserSession{}).Where("id = ?", f.parent.ID).Count(&count).Error; err != nil || count != 0 {
				t.Fatal("POST did not revoke parent", err)
			}
			if rec := f.userinfo(credentials["access_token"].(string)); rec.Code == 200 {
				t.Fatal("revoked parent still accepted")
			}
		})
	}
}

// Retain a standard HTTP regression alongside the browser test for CI without Chromium.
func TestLogoutConfirmationHeaders(t *testing.T) {
	f := setup(t)
	hint := f.exchange(t, f.code(t))["id_token"].(string)
	f.s.Config.Clients[0].PostLogoutRedirectURIs = append(f.s.Config.Clients[0].PostLogoutRedirectURIs, "https://other.example/bye")
	for _, destination := range []string{"", "https://docs.example/bye", "https://other.example/bye"} {
		q := url.Values{"id_token_hint": {hint}, "post_logout_redirect_uri": {destination}}
		req := httptest.NewRequest("GET", f.s.Config.Issuer+"/oidc/logout?"+q.Encode(), nil)
		rec := httptest.NewRecorder()
		f.s.Atomic(func(w http.ResponseWriter, r *http.Request) { f.s.Logout(w, r, f.parent.ID) })(rec, req)
		if rec.Code != 200 {
			t.Fatalf("confirmation: %d %s", rec.Code, rec.Body.String())
		}
		if got := rec.Header().Get("Referrer-Policy"); got != "same-origin" {
			t.Errorf("confirmation referrer policy=%q", got)
		}
		expected := "default-src 'none'; frame-ancestors 'none'; form-action 'self'"
		if destination != "" {
			u, _ := url.Parse(destination)
			expected += " " + u.Scheme + "://" + u.Host
		}
		if got := rec.Header().Get("Content-Security-Policy"); got != expected {
			t.Errorf("confirmation CSP=%q want=%q", got, expected)
		}
	}
	rec := httptest.NewRecorder()
	f.s.JWKS(rec, httptest.NewRequest("GET", f.s.Config.Issuer+"/oidc/jwks", nil))
	if rec.Header().Get("Referrer-Policy") != "no-referrer" {
		t.Fatal("other endpoints changed policy")
	}
	q := url.Values{"id_token_hint": {hint}, "post_logout_redirect_uri": {"https://evil.example/bye"}}
	rec = httptest.NewRecorder()
	req := httptest.NewRequest("GET", f.s.Config.Issuer+"/oidc/logout?"+q.Encode(), nil)
	f.s.Atomic(func(w http.ResponseWriter, r *http.Request) { f.s.Logout(w, r, f.parent.ID) })(rec, req)
	if rec.Code != 400 || strings.Contains(rec.Header().Get("Content-Security-Policy"), "evil.example") {
		t.Fatal("unregistered callback allowed")
	}
}
