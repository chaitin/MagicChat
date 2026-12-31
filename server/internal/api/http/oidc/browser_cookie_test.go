package oidc

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"app/internal/application/account"
	"app/internal/application/oidcprovider"
	"app/internal/auth"

	"github.com/labstack/echo/v4"
)

type browserCookieAuthenticator struct{ token string }

func (a *browserCookieAuthenticator) AuthenticateSession(_ context.Context, token string) (account.AuthenticatedSession, error) {
	a.token = token
	return account.AuthenticatedSession{ID: "parent"}, nil
}

func TestOIDCBrowserCookieHasLimitedRouteAndTransportScope(t *testing.T) {
	for _, flag := range []string{"", "false", "true"} {
		t.Run("flag="+flag, func(t *testing.T) {
			t.Setenv("MAGICDOC_TEST_CROSS_SITE_LOGIN", flag)
			for _, tc := range []struct {
				name, path, scheme, forwarded, main, want string
				host                                      string
				duplicate                                 bool
			}{
				{name: "authorize", path: "/oidc/authorize", scheme: "https", want: "oidc"},
				{name: "resume", path: "/oidc/resume", scheme: "https", want: "oidc"},
				{name: "TLS proxy", path: "/oidc/authorize", scheme: "http", forwarded: "https", want: "oidc"},
				{name: "plain HTTP", path: "/oidc/authorize", scheme: "http"},
				{name: "ambiguous cookie", path: "/oidc/authorize", scheme: "https", duplicate: true},
				{name: "logout", path: "/oidc/logout", scheme: "https"},
				{name: "ordinary cookie wins", path: "/oidc/authorize", scheme: "https", main: "main", want: "main"},
				{name: "production domain rejects test cookie even with flag", path: "/oidc/authorize", scheme: "https", host: "chat.example.com"},
			} {
				t.Run(tc.name, func(t *testing.T) {
					a := &browserCookieAuthenticator{}
					e := echo.New()
					register(e, a, func(c echo.Context, _ func(*oidcprovider.Service, echo.Context) error, _ ...func()) error {
						return c.NoContent(204)
					})
					host := tc.host
					if host == "" {
						host = "10.10.6.234:8443"
					}
					r := httptest.NewRequest("GET", tc.scheme+"://"+host+tc.path, nil)
					r.Header.Set("X-Forwarded-Proto", tc.forwarded)
					r.AddCookie(&http.Cookie{Name: auth.OIDCBrowserSessionCookie, Value: "oidc"})
					if tc.duplicate {
						r.AddCookie(&http.Cookie{Name: auth.OIDCBrowserSessionCookie, Value: "duplicate"})
					}
					if tc.main != "" {
						r.AddCookie(&http.Cookie{Name: "user_session", Value: tc.main})
					}
					e.ServeHTTP(httptest.NewRecorder(), r)
					want := tc.want
					if flag != "true" && want == "oidc" {
						want = ""
					}
					if a.token != want {
						t.Fatal("OIDC browser cookie accepted outside intended scope or overrode primary credentials")
					}
				})
			}
		})
	}
}
