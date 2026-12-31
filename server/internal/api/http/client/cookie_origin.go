package client

import (
	"net"
	"net/http"
	"net/url"
	"strings"

	"github.com/labstack/echo/v4"
)

// A cookie belongs to the app origin, even when an embedded editor is same-site.
// Navigation filtering in a WebView cannot stop the editor's fetch/form writes.
func trustedCookieRequest(c echo.Context, credential sessionCredential) bool {
	if credential.source != "cookie" || credential.token == "" {
		return true
	}
	r := c.Request()
	switch r.Method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return true
	}
	site := r.Header.Get("Sec-Fetch-Site")
	if site != "" && site != "same-origin" && site != "none" {
		return false
	}
	expected := &url.URL{Scheme: c.Scheme(), Host: r.Host}
	if values, present := r.Header["Origin"]; present {
		if len(values) != 1 {
			return false
		}
		origin, err := url.Parse(values[0])
		return err == nil && origin.Path == "" && origin.RawQuery == "" && origin.Fragment == "" && sameOrigin(origin, expected)
	}
	if referer := r.Referer(); referer != "" {
		origin, err := url.Parse(referer)
		return err == nil && sameOrigin(origin, expected)
	}
	// Fetch Metadata is set by the browser and cannot be forged by frame scripts.
	// Clients without any browser provenance must use explicit bearer credentials.
	return site == "same-origin"
}

func sameOrigin(a, b *url.URL) bool {
	canonical := func(u *url.URL) string {
		if u.User != nil || u.Hostname() == "" || (u.Scheme != "http" && u.Scheme != "https") {
			return ""
		}
		port := u.Port()
		if port == "" {
			if u.Scheme == "https" {
				port = "443"
			} else {
				port = "80"
			}
		}
		return u.Scheme + "://" + net.JoinHostPort(strings.ToLower(u.Hostname()), port)
	}
	aOrigin := canonical(a)
	return aOrigin != "" && aOrigin == canonical(b)
}
