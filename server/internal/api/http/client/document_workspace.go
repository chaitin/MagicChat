package client

import (
	"app/internal/application/account"
	"context"
	"net/http"
	"net/url"
	"os"
	"strings"

	"github.com/labstack/echo/v4"
)

// Native hosts navigate an isolated browser session with an Authorization header.
// The credential never enters a URL, HTML, a renderer bridge or localStorage.
// The browser session belongs to the native login, so revocation also ends
// document access. Session expiry and account/project permissions remain enforced.
func (a *AccountAPI) documentWorkspace(c echo.Context) error {
	noCache(c)
	credential, valid := sessionCredentialFromRequest(c.Request())
	if !valid || credential.token == "" || c.Request().Header.Get("Authorization") == "" {
		return writeFailure(c, 401, "unauthorized", "请从已登录客户端打开文档")
	}
	current, ok := CurrentAccountSession(c)
	if !ok {
		return writeFailure(c, 401, "unauthorized", "请登录")
	}
	destination := c.QueryParam("path")
	if destination == "" {
		destination = "/documents"
	}
	parsed, err := url.Parse(destination)
	if err != nil || parsed.IsAbs() || parsed.Host != "" || parsed.Fragment != "" || strings.ContainsAny(destination, "\\\r\n") || !(parsed.Path == "/documents" || strings.HasPrefix(parsed.Path, "/documents/")) {
		return writeFailure(c, 400, "invalid_request", "文档路径无效")
	}
	// Development can serve the existing web bundle on another local port. The
	// override cannot redirect credentials to a different hostname or public host.
	target := destination
	if raw := strings.TrimRight(os.Getenv("DOCUMENT_CLIENT_URL"), "/"); raw != "" {
		base, e := url.Parse(raw)
		host := c.Request().Host
		requestHost := strings.Split(host, ":")[0]
		if e != nil || base.User != nil || base.RawQuery != "" || base.Fragment != "" || base.Path != "" || base.Scheme != "http" || !(base.Hostname() == "localhost" || base.Hostname() == "127.0.0.1") || base.Hostname() != requestHost {
			return writeFailure(c, 503, "service_unavailable", "本地文档客户端地址配置无效")
		}
		target = raw + destination
	}
	issuer, ok := a.accounts.(interface {
		CreateDocumentBrowserSession(context.Context, string) (account.SessionCredential, error)
	})
	if !ok {
		return writeFailure(c, 503, "service_unavailable", "文档会话服务暂不可用")
	}
	browser, err := issuer.CreateDocumentBrowserSession(c.Request().Context(), current.ID)
	if err != nil {
		return writeAccountError(c, err)
	}
	setSessionCookie(c, browser.Token, browser.ExpiresAt)
	return c.Redirect(http.StatusSeeOther, target)
}
