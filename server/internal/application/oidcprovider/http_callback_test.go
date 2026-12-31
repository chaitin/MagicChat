package oidcprovider

import (
	"net/url"
	"strings"
	"testing"
)

func TestHTTPCallbackCodeFlow(t *testing.T) {
	for _, callback := range []string{
		"http://10.10.4.141:18084/studio/auth/callback",
		"https://docs.example/登录回调",
		"HTTPS://docs.example/callback",
		"http://docs.example/登录回调",
		"HTTP://docs.example/callback",
	} {
		t.Run(callback, func(t *testing.T) {
			f := setup(t)
			f.s.Config.Clients[0].RedirectURIs = []string{callback}
			provider, err := New(f.db, f.s.Config)
			if err != nil {
				t.Fatal(err)
			}
			f.s = provider
			q := authorizeQuery()
			q.Set("redirect_uri", callback)
			rec := f.authorize(t, q)
			registered, _ := url.Parse(callback)
			target, err := url.Parse(rec.Header().Get("Location"))
			if err != nil || rec.Code != 303 && rec.Code != 302 || target.Query().Get("code") == "" || target.Scheme != registered.Scheme || target.Host != registered.Host || target.Path != registered.Path || target.Query().Get("state") != q.Get("state") {
				t.Fatalf("HTTP callback failed: %d %s", rec.Code, rec.Body.String())
			}
			result := tokens(t, f.post(t, "/oidc/token", url.Values{
				"grant_type": {"authorization_code"}, "code": {target.Query().Get("code")},
				"redirect_uri": {callback}, "code_verifier": {verifier},
			}))
			if result["id_token"] == nil || f.userinfo(result["access_token"].(string)).Code != 200 {
				t.Fatal("HTTP callback did not produce usable tokens")
			}
			otherScheme := *registered
			if registered.Scheme == "http" {
				otherScheme.Scheme = "https"
			} else {
				otherScheme.Scheme = "http"
			}
			unregistered := []string{
				callback + "/other", callback + "?extra=yes",
				strings.Replace(callback, registered.Host, "other.example", 1),
				otherScheme.String(),
			}
			if registered.String() != callback {
				unregistered = append(unregistered, registered.String())
			}
			for _, other := range unregistered {
				q.Set("redirect_uri", other)
				rec := f.authorize(t, q)
				if rec.Code != 400 || rec.Header().Get("Location") != "" {
					t.Fatalf("unregistered callback accepted: %q, HTTP %d", other, rec.Code)
				}
			}
		})
	}
}
