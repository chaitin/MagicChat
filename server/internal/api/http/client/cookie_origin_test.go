package client

import (
	"app/internal/auth"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/labstack/echo/v4"
)

func TestCookieWritesRequireAppOrigin(t *testing.T) {
	for _, tt := range []struct {
		name, origin, referer, site, bearer string
		want                                int
	}{
		{name: "same origin", origin: "https://chat.example.com", site: "same-origin", want: 200},
		{name: "same-site editor no-CORS POST", origin: "https://docs.example.com", site: "same-site", want: 403},
		{name: "other port", origin: "https://chat.example.com:8444", want: 403},
		{name: "null origin", origin: "null", referer: "https://chat.example.com/documents", want: 403},
		{name: "no provenance", want: 403},
		{name: "same-site without origin", site: "same-site", want: 403},
		{name: "cross-site without origin", site: "cross-site", want: 403},
		{name: "same-origin fetch metadata", site: "same-origin", want: 200},
		{name: "same-origin referer", referer: "https://chat.example.com/documents", want: 200},
		{name: "editor referer", referer: "https://docs.example.com/studio/", want: 403},
		{name: "malformed origin", origin: "https://chat.example.com/path", want: 403},
		{name: "default port", origin: "https://chat.example.com:443", want: 200},
		{name: "native bearer", bearer: "native-token", want: 200},
	} {
		t.Run(tt.name, func(t *testing.T) {
			service := &fakeAccountService{}
			calls := 0
			a := NewAccountAPI(service, service, nil)
			e := echo.New()
			e.POST("/api/client/mutate", func(c echo.Context) error { calls++; return c.NoContent(200) }, a.RequireSession)
			r := httptest.NewRequest(http.MethodPost, "https://chat.example.com/api/client/mutate", strings.NewReader(`{"mutation":true}`))
			r.Header.Set("Content-Type", "text/plain")
			r.Header.Set("Sec-Fetch-Mode", "no-cors")
			r.AddCookie(&http.Cookie{Name: UserSessionCookieName, Value: "browser-session"})
			if tt.origin != "" {
				r.Header.Set("Origin", tt.origin)
			}
			if tt.referer != "" {
				r.Header.Set("Referer", tt.referer)
			}
			if tt.site != "" {
				r.Header.Set("Sec-Fetch-Site", tt.site)
			}
			if tt.bearer != "" {
				r.Header.Set("Authorization", "Bearer "+tt.bearer)
			}
			w := httptest.NewRecorder()
			e.ServeHTTP(w, r)
			if w.Code != tt.want {
				t.Fatalf("%d: %s", w.Code, w.Body.String())
			}
			if tt.want == 403 && (calls != 0 || service.authToken != "") {
				t.Fatal("rejected request reached authentication or mutation")
			}
			if tt.want == 200 && calls != 1 {
				t.Fatal("trusted request did not reach handler")
			}
		})
	}
}

func TestOIDCOnlyCookieCannotAuthenticateAccountAPI(t *testing.T) {
	service := &fakeAccountService{}
	a := NewAccountAPI(service, service, nil)
	e := echo.New()
	e.GET("/api/client/me", func(c echo.Context) error { t.Fatal("OIDC cookie authenticated account API"); return nil }, a.RequireSession)
	r := httptest.NewRequest("GET", "https://chat.example/api/client/me", nil)
	r.AddCookie(&http.Cookie{Name: auth.OIDCBrowserSessionCookie, Value: "browser-session"})
	w := httptest.NewRecorder()
	e.ServeHTTP(w, r)
	if w.Code != 401 || service.authToken != "" {
		t.Fatal("account API accepted OIDC-only cookie")
	}
}

func TestCookieOriginProtectsLogoutAndAllowsReadsAndProxy(t *testing.T) {
	service := &fakeAccountService{}
	a := NewAccountAPI(service, service, nil)
	e := echo.New()
	a.RegisterPublicRoutes(e)
	e.GET("/api/client/read", func(c echo.Context) error { return c.NoContent(200) }, a.RequireSession)
	e.PATCH("/api/client/me", func(c echo.Context) error { return c.NoContent(200) }, a.RequireSession)
	for _, tt := range []struct {
		method, path, origin, scheme string
		want                         int
	}{
		{"POST", "/api/client/auth/logout", "https://docs.example.com", "https", 403},
		{"GET", "/api/client/read", "https://docs.example.com", "https", 200},
		{"PATCH", "/api/client/me", "https://chat.example.com", "https", 200},
		{"PATCH", "/api/client/me", "https://docs.example.com", "https", 403},
	} {
		r := httptest.NewRequest(tt.method, "http://chat.example.com"+tt.path, nil)
		r.Header.Set("X-Forwarded-Proto", tt.scheme)
		r.Header.Set("X-Forwarded-Host", "docs.example.com")
		r.Header.Set("Origin", tt.origin)
		r.AddCookie(&http.Cookie{Name: UserSessionCookieName, Value: "browser-session"})
		w := httptest.NewRecorder()
		e.ServeHTTP(w, r)
		if w.Code != tt.want {
			t.Fatalf("%s %s: %d %s", tt.method, tt.path, w.Code, w.Body.String())
		}
	}
	if service.logoutToken != "" {
		t.Fatal("editor revoked the session")
	}
}
