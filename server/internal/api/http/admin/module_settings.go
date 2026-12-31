package admin

import (
	settingsapp "app/internal/application/settings"
	"context"
	"github.com/labstack/echo/v4"
)

type ModuleSettingsService interface {
	GetModules(context.Context) (settingsapp.ModuleSettings, error)
	UpdateModules(context.Context, settingsapp.ModuleSettings) (settingsapp.ModuleSettings, error)
}

func RegisterModuleSettings(group *echo.Group, service ModuleSettingsService) {
	group.GET("/settings/modules", func(c echo.Context) error {
		noCacheModules(c)
		value, err := service.GetModules(c.Request().Context())
		if err != nil {
			return writeSettingsError(c, err)
		}
		return writeSuccess(c, 200, value)
	})
	group.PUT("/settings/modules", func(c echo.Context) error {
		noCacheModules(c)
		var input settingsapp.ModuleSettings
		if err := c.Bind(&input); err != nil {
			return writeFailure(c, 400, "invalid_request", "请求格式错误")
		}
		value, err := service.UpdateModules(c.Request().Context(), input)
		if err != nil {
			return writeSettingsError(c, err)
		}
		return writeSuccess(c, 200, value)
	})
}

func noCacheModules(c echo.Context) { c.Response().Header().Set("Cache-Control", "no-store") }
