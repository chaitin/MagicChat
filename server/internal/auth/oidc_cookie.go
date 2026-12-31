package auth

import (
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"time"
)

// OIDCBrowserSessionCookie is a short-lived browser presentation of an existing
// account session. Only the OIDC authorize/resume routes accept it; account APIs
// continue to require their original credentials and origin checks.
const OIDCBrowserSessionCookie = "__Host-magicchat-oidc-session"

// OIDCCrossSiteTestOrigin permits this compatibility mode only when explicitly
// enabled and addressed by a private/loopback HTTPS IP. DNS-based production
// deployments cannot inherit it, even if the test flag is accidentally retained.
func OIDCCrossSiteTestOrigin(raw string) bool {
	if os.Getenv("MAGICDOC_TEST_CROSS_SITE_LOGIN") != "true" {
		return false
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
		return false
	}
	ip, err := netip.ParseAddr(u.Hostname())
	return err == nil && (ip.IsPrivate() || ip.IsLoopback())
}

func SetOIDCBrowserSessionCookie(w http.ResponseWriter, token string) {
	maxAge := 300
	if token == "" {
		maxAge = -1
	}
	http.SetCookie(w, &http.Cookie{
		Name: OIDCBrowserSessionCookie, Value: token, Path: "/",
		HttpOnly: true, Secure: true, SameSite: http.SameSiteNoneMode,
		MaxAge: maxAge, Expires: time.Now().Add(time.Duration(maxAge) * time.Second),
	})
}
