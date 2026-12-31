package httpserver

import (
	"app/internal/config"
	"github.com/labstack/echo/v4"
	"gorm.io/gorm"
	"net/http"
	"strings"
)

func uiClientGate(enabled bool) echo.MiddlewareFunc {
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			if !enabled {
				return next(c)
			}
			path := c.Request().URL.Path
			// These routes carry message bodies/attachments or can expose a topic's
			// source message. Other account operations remain usable for upgrading.
			carriesMessages := strings.HasPrefix(path, "/api/client/search/messages") || strings.HasPrefix(path, "/api/client/conversations") || strings.HasPrefix(path, "/api/client/v2/sync") || strings.HasPrefix(path, "/api/client/temporary-files") || strings.HasSuffix(path, "/ws")
			// Project bindings are owned by application integrations and do not
			// serialize messages. Keep their capability contract independent.
			parts := strings.Split(strings.TrimPrefix(path, "/api/client/conversations/"), "/")
			if strings.HasPrefix(path, "/api/client/conversations/") && len(parts) >= 2 && parts[1] == "projects" {
				carriesMessages = false
			}
			const groupSyncPrefix = "/api/client/v2/sync/groups/"
			if c.Request().Method == http.MethodGet && strings.HasPrefix(path, groupSyncPrefix) {
				groupParts := strings.Split(strings.TrimPrefix(path, groupSyncPrefix), "/")
				if len(groupParts) == 2 && groupParts[0] != "" && groupParts[1] == "projects" {
					carriesMessages = false
				}
			}
			if carriesMessages && c.Request().Header.Get("X-MagicChat-UI-Version") != "1" && !(strings.HasSuffix(path, "/ws") && c.QueryParam("ui_version") == "1") {
				return failure(c, http.StatusUpgradeRequired, "client_upgrade_required", "请升级客户端后查看应用消息")
			}
			return next(c)
		}
	}
}
func requireUISchema(db *gorm.DB, c config.UIMessagesConfig) error {
	if !c.Enabled {
		return nil
	}
	if c.RequestRate == 0 {
		c = config.DefaultUIMessagesConfig()
	}
	if err := c.Validate(); err != nil {
		return err
	}
	for _, table := range []string{"message_ui_search", "message_ui_choice_versions", "app_ui_send_requests", "message_ui_assets", "message_ui_attachments", "ui_ingest_buckets", "ui_ingest_leases"} {
		if !db.Migrator().HasTable(table) {
			return echo.NewHTTPError(500, "UI schema migration required")
		}
	}
	if db.Dialector.Name() == "postgres" {
		var ready bool
		err := db.Raw("SELECT EXISTS (SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid WHERE c.relname='message_ui_search_text_trgm' AND i.indisvalid)").Scan(&ready).Error
		if err != nil {
			return err
		}
		if !ready {
			return echo.NewHTTPError(500, "UI full-text index required")
		}
		var missing int64
		if err := db.Raw("SELECT COUNT(*) FROM messages m WHERE m.body->>'type'='ui' AND m.revoked_at IS NULL AND m.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM message_ui_search s WHERE s.message_id=m.id)").Scan(&missing).Error; err != nil {
			return err
		}
		if missing > 0 {
			return echo.NewHTTPError(500, "UI full-text backfill required")
		}
	}
	return nil
}
