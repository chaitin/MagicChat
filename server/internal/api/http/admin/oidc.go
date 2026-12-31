package admin

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"

	"app/internal/application/oidcprovider"
	"app/internal/application/servicedelegation"
	"app/internal/config"
	"github.com/labstack/echo/v4"
)

type OIDCAPI struct {
	manager     *oidcprovider.Manager
	adminOrigin string
}

func NewOIDCAPI(manager *oidcprovider.Manager, adminOrigin string) *OIDCAPI {
	return &OIDCAPI{manager: manager, adminOrigin: adminOrigin}
}
func (a *OIDCAPI) RegisterRoutes(group *echo.Group) {
	group.GET("/oidc", a.get)
	group.PUT("/oidc", a.setEnabled)
	group.POST("/oidc/clients", a.saveClient)
	group.PUT("/oidc/clients/:id", a.saveClient)
	group.DELETE("/oidc/clients/:id", a.deleteClient)
	group.POST("/oidc/signing-keys/rotate", a.rotate)
	group.POST("/oidc/clients/:id/reset-secret", a.resetSecret)
}
func (a *OIDCAPI) get(c echo.Context) error {
	c.Response().Header().Set("Cache-Control", "no-store")
	state, err := a.manager.Get(c.Request().Context())
	if err != nil {
		return writeOIDCError(c, err)
	}
	return writeSuccess(c, 200, state)
}
func (a *OIDCAPI) trustedWrite(c echo.Context) bool {
	r := c.Request()
	if site := r.Header.Get("Sec-Fetch-Site"); site != "" && site != "same-origin" && site != "none" {
		return false
	}
	if origin := r.Header.Get("Origin"); origin != "" {
		return origin == a.adminOrigin
	}
	if ref := r.Referer(); ref != "" {
		u, e := url.Parse(ref)
		return e == nil && u.Scheme+"://"+u.Host == a.adminOrigin
	}
	return r.Header.Get("Sec-Fetch-Site") == "same-origin"
}
func (a *OIDCAPI) decode(c echo.Context, value any) error {
	c.Response().Header().Set("Cache-Control", "no-store")
	if !a.trustedWrite(c) {
		return echo.NewHTTPError(403, "请求来源无效")
	}
	if !strings.HasPrefix(c.Request().Header.Get("Content-Type"), "application/json") {
		return echo.NewHTTPError(400, "请求格式错误")
	}
	c.Request().Body = http.MaxBytesReader(c.Response(), c.Request().Body, 128<<10)
	data, err := io.ReadAll(c.Request().Body)
	if err != nil || servicedelegation.StrictJSON(data, value) != nil {
		return echo.NewHTTPError(400, "请求格式错误")
	}
	return nil
}
func (a *OIDCAPI) setEnabled(c echo.Context) error {
	var input struct {
		Version            *int64          `json:"expected_version"`
		Enabled            json.RawMessage `json:"enabled"`
		Delegation         json.RawMessage `json:"delegation"`
		DelegationVersion  *int64          `json:"expected_delegation_version"`
		Reapprove          json.RawMessage `json:"reapprove_clients"`
		ConfirmAccessModel bool            `json:"confirm_access_model"`
	}
	if err := a.decode(c, &input); err != nil {
		return err
	}
	if input.Version == nil || *input.Version < 1 {
		return writeFailure(c, 400, "invalid_request", "缺少配置版本")
	}
	var state oidcprovider.ManagementState
	var err error
	if len(input.Delegation) > 0 {
		var cfg servicedelegation.Config
		var reapprove []string
		if len(input.Enabled) > 0 || input.DelegationVersion == nil || *input.DelegationVersion < 1 || string(input.Delegation) == "null" || servicedelegation.StrictJSON(input.Delegation, &cfg) != nil {
			return writeFailure(c, 400, "invalid_request", "委托配置格式错误")
		}
		if len(input.Reapprove) > 0 && (string(input.Reapprove) == "null" || json.Unmarshal(input.Reapprove, &reapprove) != nil) {
			return writeFailure(c, 400, "invalid_request", "重新批准名单格式错误")
		}
		state, err = a.manager.SaveDelegation(c.Request().Context(), *input.Version, *input.DelegationVersion, cfg, reapprove, input.ConfirmAccessModel)
	} else {
		var enabled bool
		if len(input.Enabled) == 0 || string(input.Enabled) == "null" || input.DelegationVersion != nil || len(input.Reapprove) > 0 || input.ConfirmAccessModel || json.Unmarshal(input.Enabled, &enabled) != nil {
			return writeFailure(c, 400, "invalid_request", "请选择是否启用 OIDC")
		}
		state, err = a.manager.SetEnabled(c.Request().Context(), *input.Version, enabled)
	}
	if err != nil {
		return writeOIDCError(c, err)
	}
	return writeSuccess(c, 200, state)
}

type oidcClientInput struct {
	Version int64             `json:"expected_version"`
	Client  config.OIDCClient `json:"client"`
}

func (a *OIDCAPI) saveClient(c echo.Context) error {
	var input oidcClientInput
	if err := a.decode(c, &input); err != nil {
		return err
	}
	if input.Client.ClientSecretHash != "" {
		return writeFailure(c, 400, "invalid_request", "客户端 Secret 只能由服务端生成")
	}
	create := c.Request().Method == "POST"
	if !create && c.Param("id") != input.Client.ID {
		return writeFailure(c, 400, "invalid_request", "不能修改客户端 ID")
	}
	state, err := a.manager.SaveClient(c.Request().Context(), input.Version, input.Client, create)
	if err != nil {
		return writeOIDCError(c, err)
	}
	status := 200
	if create {
		status = 201
	}
	return writeSuccess(c, status, state)
}
func (a *OIDCAPI) deleteClient(c echo.Context) error {
	var input struct {
		Version int64 `json:"expected_version"`
	}
	if err := a.decode(c, &input); err != nil {
		return err
	}
	state, err := a.manager.DeleteClient(c.Request().Context(), input.Version, c.Param("id"))
	if err != nil {
		return writeOIDCError(c, err)
	}
	return writeSuccess(c, 200, state)
}
func (a *OIDCAPI) resetSecret(c echo.Context) error {
	var input struct {
		Version int64 `json:"expected_version"`
	}
	if err := a.decode(c, &input); err != nil {
		return err
	}
	state, err := a.manager.ResetClientSecret(c.Request().Context(), input.Version, c.Param("id"))
	if err != nil {
		return writeOIDCError(c, err)
	}
	return writeSuccess(c, 200, state)
}
func (a *OIDCAPI) rotate(c echo.Context) error {
	var input struct {
		Version           int64  `json:"expected_version"`
		Purpose           string `json:"purpose"`
		CompromisedKID    string `json:"compromised_kid"`
		DelegationVersion *int64 `json:"expected_delegation_version"`
	}
	if err := a.decode(c, &input); err != nil {
		return err
	}
	if input.Purpose != "" && input.Purpose != "oidc" && input.Purpose != "delegation" {
		return writeFailure(c, 400, "invalid_request", "未知密钥用途")
	}
	if input.Purpose == "delegation" && (input.DelegationVersion == nil || *input.DelegationVersion < 1) {
		return writeFailure(c, 400, "invalid_request", "缺少委托配置版本")
	}
	if input.Purpose != "delegation" && input.DelegationVersion != nil {
		return writeFailure(c, 400, "invalid_request", "普通签名密钥轮换不接受委托版本")
	}
	var state oidcprovider.ManagementState
	var err error
	if input.CompromisedKID != "" {
		if input.Purpose != "delegation" {
			return writeFailure(c, 400, "invalid_request", "紧急失效仅用于委托签名密钥")
		}
		state, err = a.manager.EmergencyDelegationSigningKey(c.Request().Context(), input.Version, *input.DelegationVersion, input.CompromisedKID)
	} else if input.Purpose == "delegation" {
		state, err = a.manager.RotateDelegationSigningKey(c.Request().Context(), input.Version, *input.DelegationVersion)
	} else {
		state, err = a.manager.RotateSigningKey(c.Request().Context(), input.Version)
	}
	if err != nil {
		return writeOIDCError(c, err)
	}
	return writeSuccess(c, 200, state)
}
func writeOIDCError(c echo.Context, err error) error {
	var validation *oidcprovider.ValidationError
	switch {
	case errors.Is(err, oidcprovider.ErrConflict):
		return writeFailure(c, 409, "conflict", err.Error())
	case errors.Is(err, oidcprovider.ErrClientNotFound):
		return writeFailure(c, 404, "not_found", err.Error())
	case errors.As(err, &validation):
		return writeFailure(c, 400, "invalid_request", validation.Message)
	default:
		return writeFailure(c, 500, "internal_error", "OIDC 配置服务暂不可用")
	}
}
