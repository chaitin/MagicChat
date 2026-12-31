package client

import (
	"app/internal/config"
	"context"
	"github.com/labstack/echo/v4"
)

// The host publishes the meeting site and canonical identity origin. Meeting operations are
// authenticated by and sent directly to that service.
type MeetingConfigService interface {
	MeetingConfig(context.Context) (config.MagicMeetConfig, error)
}

func RegisterRTCLaunch(g *echo.Group, service MeetingConfigService, identityOrigin string) {
	g.GET("/rtc/launch", func(c echo.Context) error {
		c.Response().Header().Set("Cache-Control", "no-store")
		value, err := service.MeetingConfig(c.Request().Context())
		if err != nil {
			return writeFailure(c, 500, "internal_error", "服务端错误")
		}
		return writeSuccess(c, 200, map[string]any{"url": value.PublicURL, "enabled": value.Enabled && value.PublicURL != "", "identity_origin": identityOrigin})
	})
}
