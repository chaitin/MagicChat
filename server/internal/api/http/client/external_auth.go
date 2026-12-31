package client

import (
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"app/internal/application/externalauth"

	"github.com/labstack/echo/v4"
)

const (
	externalAuthStateCookieName = "third_party_login_state"
	externalAuthCookiePath      = "/api/client/auth/third-party/"
)

type ExternalAuthAPI struct {
	auth         externalauth.ServiceAPI
	clientOrigin string
}

func NewExternalAuthAPI(auth externalauth.ServiceAPI, clientOrigin string) *ExternalAuthAPI {
	return &ExternalAuthAPI{
		auth:         auth,
		clientOrigin: strings.TrimRight(strings.TrimSpace(clientOrigin), "/"),
	}
}

func (a *ExternalAuthAPI) RegisterPublicRoutes(router *echo.Echo) {
	router.GET("/api/client/auth/third-party/:key/start", a.start)
	router.GET("/api/client/auth/third-party/:key/desktop/start", a.startDesktop)
	router.POST("/api/client/auth/third-party/:key/desktop/redeem", a.redeemDesktop)
	router.GET("/api/client/auth/third-party/:key/callback", a.finish)
}

// start godoc
//
// @Summary 发起第三方登录
// @Description 根据登录方式 Key 创建第三方登录状态，并重定向到第三方授权地址。
// @Tags 客户端认证
// @Produce json
// @Param key path string true "第三方登录方式 Key"
// @Param redirect query string false "登录成功后的站内跳转路径"
// @Success 302
// @Failure 400 {object} errorEnvelope
// @Failure 404 {object} errorEnvelope
// @Failure 500 {object} errorEnvelope
// @Router /api/client/auth/third-party/{key}/start [get]
func (a *ExternalAuthAPI) start(c echo.Context) error {
	return a.begin(c, nil)
}

func (a *ExternalAuthAPI) startDesktop(c echo.Context) error {
	q := c.QueryParams()
	port, err := strconv.Atoi(q.Get("port"))
	if err != nil || len(q) != 3 || len(q["port"]) != 1 || len(q["state"]) != 1 || len(q["code_challenge"]) != 1 {
		return writeFailure(c, http.StatusBadRequest, "invalid_request", "桌面登录参数错误")
	}
	return a.begin(c, &externalauth.DesktopLogin{Port: port, State: q.Get("state"), Challenge: q.Get("code_challenge")})
}

func (a *ExternalAuthAPI) begin(c echo.Context, desktop *externalauth.DesktopLogin) error {
	c.Response().Header().Set("Cache-Control", "no-store")
	c.Response().Header().Set("Referrer-Policy", "no-referrer")
	result, err := a.auth.Start(c.Request().Context(), externalauth.StartCommand{
		Desktop:     desktop,
		ProviderKey: c.Param("key"), Redirect: c.QueryParam("redirect"), CallbackURLForProvider: a.callbackURLForProvider,
		IP: c.RealIP(), UserAgent: c.Request().UserAgent(),
	})
	if result.State != "" {
		setExternalAuthStateCookie(c, result.State, result.ExpiresAt)
	}
	if err != nil {
		return writeExternalAuthError(c, err)
	}
	return c.Redirect(http.StatusFound, result.AuthorizeURL)
}

// finish godoc
//
// @Summary 完成第三方登录
// @Description 处理第三方登录回调，创建或关联普通用户并写入用户登录 Session。
// @Tags 客户端认证
// @Produce json
// @Param key path string true "第三方登录方式 Key"
// @Param code query string true "第三方授权码"
// @Param state query string true "第三方登录状态"
// @Success 302
// @Failure 400 {object} errorEnvelope
// @Failure 401 {object} errorEnvelope
// @Failure 404 {object} errorEnvelope
// @Failure 409 {object} errorEnvelope
// @Failure 500 {object} errorEnvelope
// @Router /api/client/auth/third-party/{key}/callback [get]
func (a *ExternalAuthAPI) finish(c echo.Context) error {
	c.Response().Header().Set("Cache-Control", "no-store")
	c.Response().Header().Set("Referrer-Policy", "no-referrer")
	cookieState := ""
	if cookie, err := c.Cookie(externalAuthStateCookieName); err == nil {
		cookieState = cookie.Value
	}
	result, err := a.auth.Finish(c.Request().Context(), externalauth.FinishCommand{
		Denied:      c.QueryParam("error") != "",
		ProviderKey: c.Param("key"), Code: callbackCode(c), State: c.QueryParam("state"),
		CookieState: cookieState, CallbackURLForProvider: a.callbackURLForProvider, IP: c.RealIP(), UserAgent: c.Request().UserAgent(),
	})
	if err != nil {
		return writeExternalAuthError(c, err)
	}
	if result.Desktop {
		clearExternalAuthStateCookie(c)
	} else {
		setSessionCookie(c, result.Session.Token, result.Session.ExpiresAt)
	}
	return c.Redirect(http.StatusFound, result.RedirectPath)
}

func (a *ExternalAuthAPI) redeemDesktop(c echo.Context) error {
	c.Response().Header().Set("Cache-Control", "no-store")
	if !nativeRequest(c) {
		return writeFailure(c, http.StatusUnauthorized, "unauthorized", "需要桌面端授权")
	}
	var input struct {
		Code     string `json:"code"`
		Verifier string `json:"code_verifier"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(c.Response(), c.Request().Body, 2048))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&input) != nil || decoder.Decode(new(any)) != io.EOF {
		return writeFailure(c, http.StatusBadRequest, "invalid_request", "桌面登录参数错误")
	}
	session, err := a.auth.RedeemDesktop(c.Request().Context(), externalauth.DesktopRedemption{
		ProviderKey: c.Param("key"), Code: input.Code, Verifier: input.Verifier, IP: c.RealIP(), UserAgent: c.Request().UserAgent(),
	})
	if err != nil {
		return writeExternalAuthError(c, err)
	}
	return writeSuccess(c, http.StatusOK, map[string]string{"token": session.Token, "redirect": "/init?desktop-auth=complete"})
}

func (a *ExternalAuthAPI) callbackURLForProvider(providerKey string) string {
	return a.clientOrigin + "/api/client/auth/third-party/" + url.PathEscape(providerKey) + "/callback"
}

func writeExternalAuthError(c echo.Context, err error) error {
	status := http.StatusInternalServerError
	switch externalauth.ErrorCodeOf(err) {
	case externalauth.CodeInvalidRequest:
		status = http.StatusBadRequest
	case externalauth.CodeNotFound:
		status = http.StatusNotFound
	case externalauth.CodeInvalidThirdPartyLogin:
		status = http.StatusBadRequest
		if externalauth.IsOAuthFailure(err) {
			status = http.StatusUnauthorized
		}
	case externalauth.CodeInvalidCredentials:
		status = http.StatusUnauthorized
	case externalauth.CodeConflict:
		status = http.StatusConflict
	}
	return writeFailure(c, status, string(externalauth.ErrorCodeOf(err)), externalauth.ErrorMessage(err))
}

func callbackCode(c echo.Context) string {
	if code := strings.TrimSpace(c.QueryParam("code")); code != "" {
		return code
	}
	return strings.TrimSpace(c.QueryParam("authCode"))
}

func setExternalAuthStateCookie(c echo.Context, state string, expiresAt time.Time) {
	c.SetCookie(&http.Cookie{
		Name: externalAuthStateCookieName, Value: state, Path: externalAuthCookiePath,
		Expires: expiresAt, MaxAge: int(time.Until(expiresAt).Seconds()), HttpOnly: true, Secure: requestUsesHTTPS(c.Request()), SameSite: http.SameSiteLaxMode,
	})
}

func clearExternalAuthStateCookie(c echo.Context) {
	c.SetCookie(&http.Cookie{
		Name: externalAuthStateCookieName, Value: "", Path: externalAuthCookiePath,
		Expires: time.Unix(0, 0).UTC(), MaxAge: -1, HttpOnly: true, Secure: requestUsesHTTPS(c.Request()), SameSite: http.SameSiteLaxMode,
	})
}
