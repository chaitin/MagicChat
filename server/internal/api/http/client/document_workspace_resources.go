package client

import (
	"app/internal/application/document"
	"context"
	"github.com/labstack/echo/v4"
	"mime"
)

type DocumentWorkspaceAPI struct {
	service *document.ExternalDocumentService
	resolve func(context.Context) (*document.ExternalDocumentService, error)
}

func NewDocumentWorkspaceAPI(service *document.ExternalDocumentService, resolve ...func(context.Context) (*document.ExternalDocumentService, error)) *DocumentWorkspaceAPI {
	a := &DocumentWorkspaceAPI{service: service}
	if len(resolve) > 0 {
		a.resolve = resolve[0]
	}
	return a
}
func (a *DocumentWorkspaceAPI) handler(method func(*DocumentWorkspaceAPI, echo.Context) error) echo.HandlerFunc {
	return func(c echo.Context) error {
		current := *a
		if a.resolve != nil {
			service, err := a.resolve(c.Request().Context())
			if err != nil {
				return writeFailure(c, 503, "service_unavailable", "无法读取文档服务配置")
			}
			current.service = service
		}
		return method(&current, c)
	}
}
func (a *DocumentWorkspaceAPI) capabilities(c echo.Context) error {
	noCache(c)
	return writeSuccess(c, 200, a.service.Capabilities())
}
func (a *DocumentWorkspaceAPI) RegisterRoutes(group *echo.Group) {
	group.POST("/documents/:document_id/external-session", a.handler((*DocumentWorkspaceAPI).externalSession))
	group.POST("/documents/:document_id/native-rich", a.handler((*DocumentWorkspaceAPI).rebindNativeRich))
	group.GET("/documents/:document_id/external-source", a.handler((*DocumentWorkspaceAPI).externalSource))
	group.GET("/documents/capabilities", a.handler((*DocumentWorkspaceAPI).capabilities))
	group.GET("/documents/:document_id/download", a.handler((*DocumentWorkspaceAPI).download))
	group.GET("/documents/:document_id/original", a.handler((*DocumentWorkspaceAPI).original))
}
func (a *DocumentWorkspaceAPI) download(c echo.Context) error {
	noCache(c)
	current, ok := CurrentAccount(c)
	if !ok {
		return writeFailure(c, 401, "unauthorized", "请登录")
	}
	data, name, err := a.service.ExternalDownload(c.Request().Context(), current.ID, c.Param("document_id"))
	if err != nil {
		return writeDocumentError(c, err)
	}
	c.Response().Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
	c.Response().Header().Set("X-Content-Type-Options", "nosniff")
	return c.Blob(200, "application/octet-stream", data)
}
func noCache(c echo.Context) {
	c.Response().Header().Set("Cache-Control", "no-store")
	c.Response().Header().Set("Referrer-Policy", "no-referrer")
}
func (a *DocumentWorkspaceAPI) externalSession(c echo.Context) error {
	noCache(c)
	current, ok := CurrentAccountSession(c)
	if !ok {
		return writeFailure(c, 401, "unauthorized", "请登录")
	}
	var seed document.ExternalSeed
	if err := decodeStrictJSON(c, &seed); err != nil {
		return writeFailure(c, 400, "invalid_request", "请求格式错误")
	}
	result, err := a.service.ExternalSession(c.Request().Context(), current.Account.ID, current.ID, c.Param("document_id"), seed)
	if err != nil {
		return writeDocumentError(c, err)
	}
	return writeSuccess(c, 200, result)
}

func (a *DocumentWorkspaceAPI) externalSource(c echo.Context) error {
	noCache(c)
	current, ok := CurrentAccountSession(c)
	if !ok {
		return writeFailure(c, 401, "unauthorized", "请登录")
	}
	result, err := a.service.ExternalSourceSnapshot(c.Request().Context(), current.Account.ID, current.ID, c.Param("document_id"))
	if err != nil {
		return writeDocumentError(c, err)
	}
	return writeSuccess(c, 200, result)
}

func (a *DocumentWorkspaceAPI) rebindNativeRich(c echo.Context) error {
	noCache(c)
	current, ok := CurrentAccountSession(c)
	if !ok {
		return writeFailure(c, 401, "unauthorized", "请登录")
	}
	var command document.RichRebindCommand
	if err := decodeStrictJSON(c, &command); err != nil {
		return writeFailure(c, 400, "invalid_request", "请求格式错误")
	}
	result, err := a.service.RebindNativeRich(c.Request().Context(), current.Account.ID, current.ID, c.Param("document_id"), command)
	if err != nil {
		return writeDocumentError(c, err)
	}
	return writeSuccess(c, 200, result)
}
func (a *DocumentWorkspaceAPI) original(c echo.Context) error {
	noCache(c)
	user, ok := CurrentAccount(c)
	if !ok {
		return c.NoContent(401)
	}
	data, name, err := a.service.DownloadOriginal(c.Request().Context(), user.ID, c.Param("document_id"))
	if err != nil {
		return writeDocumentError(c, err)
	}
	c.Response().Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
	c.Response().Header().Set("X-Content-Type-Options", "nosniff")
	return c.Blob(200, "application/octet-stream", data)
}
