package client

import (
	"app/internal/application/account"
	"app/internal/auth"
	"app/internal/config"
	"context"
	"github.com/labstack/echo/v4"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type standaloneConfig struct{ value config.MagicDocConfig }

func (s *standaloneConfig) DocumentConfig(context.Context) (config.MagicDocConfig, error) {
	return s.value, nil
}

func TestWorkspaceSeedsOIDCCookieOnlyForAuthenticatedFirstPartyBrowser(t *testing.T) {
	for _, flag := range []string{"", "false", "true"} {
		t.Run("flag="+flag, func(t *testing.T) {
			t.Setenv("MAGICDOC_TEST_CROSS_SITE_LOGIN", flag)
			for _, tc := range []struct {
				name, site, scheme, bearer string
				authenticated, want        bool
			}{
				{"first party", "same-origin", "https", "", true, true},
				{"cross site", "cross-site", "https", "", true, false},
				{"same site other origin", "same-site", "https", "", true, false},
				{"no metadata", "", "https", "", true, false},
				{"http", "same-origin", "http", "", true, false},
				{"unauthenticated", "same-origin", "https", "", false, false},
				{"native bearer wins over cookie", "same-origin", "https", "Bearer native", true, false},
			} {
				t.Run(tc.name, func(t *testing.T) {
					e := echo.New()
					group := e.Group("/api/client", func(next echo.HandlerFunc) echo.HandlerFunc {
						return func(c echo.Context) error {
							if tc.authenticated {
								c.Set(currentSessionKey, account.AuthenticatedSession{ID: "parent"})
							}
							return next(c)
						}
					})
					RegisterStandaloneDocuments(group, &standaloneConfig{config.MagicDocConfig{Enabled: true, ExternalURL: "https://10.10.4.141:18084"}}, "https://10.10.6.234:8443")
					r := httptest.NewRequest("GET", tc.scheme+"://10.10.6.234:8443/api/client/documents/workspace", nil)
					r.Header.Set("Sec-Fetch-Site", tc.site)
					if tc.bearer != "" {
						r.Header.Set("Authorization", tc.bearer)
					}
					r.AddCookie(&http.Cookie{Name: UserSessionCookieName, Value: "existing-parent-credential"})
					w := httptest.NewRecorder()
					e.ServeHTTP(w, r)
					cookies := w.Result().Cookies()
					if tc.want && flag == "true" {
						if len(cookies) != 1 {
							t.Fatal("missing OIDC browser cookie")
						}
						ck := cookies[0]
						if ck.Name != auth.OIDCBrowserSessionCookie || ck.Value != "existing-parent-credential" || ck.Domain != "" || ck.Path != "/" || !ck.Secure || !ck.HttpOnly || ck.SameSite != http.SameSiteNoneMode || ck.MaxAge != 300 {
							t.Fatal("unsafe OIDC browser cookie")
						}
					} else if len(cookies) != 0 {
						t.Fatal("seeded OIDC browser cookie outside first-party authentication")
					}
					if strings.Contains(w.Body.String(), "existing-parent-credential") {
						t.Fatal("account credential exposed to JavaScript")
					}
				})
			}

		})
	}
}

func TestStandaloneWorkspaceUsesCurrentConfigurationWithoutProviderRequests(t *testing.T) {
	settings := &standaloneConfig{config.MagicDocConfig{Enabled: true, ExternalURL: "https://docs.example"}}
	e := echo.New()
	RegisterStandaloneDocuments(e.Group("/api/client"), settings, "https://chat.example")
	get := func() *httptest.ResponseRecorder {
		r := httptest.NewRecorder()
		e.ServeHTTP(r, httptest.NewRequest("GET", "/api/client/documents/workspace", nil))
		return r
	}
	first := get()
	if first.Code != 200 || !strings.Contains(first.Body.String(), "https://docs.example/studio/") || !strings.Contains(first.Body.String(), "https://chat.example") {
		t.Fatalf("workspace: %d %s", first.Code, first.Body.String())
	}
	settings.value.ExternalURL = "https://new.example"
	next := get()
	if next.Code != 200 || !strings.Contains(next.Body.String(), "https://new.example/studio/") {
		t.Fatalf("updated workspace: %s", next.Body.String())
	}
	settings.value.Enabled = false
	if disabled := get(); disabled.Code != 503 {
		t.Fatalf("disabled workspace: %d", disabled.Code)
	}
}

func TestWorkspaceRetiresTestCookieWithDefaultSettings(t *testing.T) {
	t.Setenv("MAGICDOC_TEST_CROSS_SITE_LOGIN", "")
	e := echo.New()
	RegisterStandaloneDocuments(e.Group("/api/client"), &standaloneConfig{config.MagicDocConfig{Enabled: true, ExternalURL: "https://docs.example.com"}}, "https://chat.example.com")
	r := httptest.NewRequest("GET", "https://chat.example.com/api/client/documents/workspace", nil)
	r.AddCookie(&http.Cookie{Name: auth.OIDCBrowserSessionCookie, Value: "old-test-credential"})
	w := httptest.NewRecorder()
	e.ServeHTTP(w, r)
	cookies := w.Result().Cookies()
	if len(cookies) != 1 || cookies[0].Name != auth.OIDCBrowserSessionCookie || cookies[0].Value != "" || cookies[0].MaxAge != -1 {
		t.Fatal("default configuration did not retire the old test cookie")
	}
	if !strings.Contains(w.Body.String(), `"test_cross_site_login":false`) {
		t.Fatal("default workspace unexpectedly enabled test iframe permissions")
	}
}
