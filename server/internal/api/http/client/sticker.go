package client

import (
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"

	"app/internal/application/sticker"
	"github.com/labstack/echo/v4"
)

type StickerAPI struct{ service *sticker.Service }

func NewStickerAPI(service *sticker.Service) *StickerAPI { return &StickerAPI{service: service} }

func (a *StickerAPI) RegisterRoutes(group *echo.Group) {
	group.GET("/me/stickers", a.list)
	group.POST("/me/stickers", a.add)
	group.DELETE("/me/stickers/:id", a.remove)
	group.GET("/stickers/:id", a.get)
}

type addStickerRequest struct {
	StickerID string `json:"sticker_id" example:"builtin:0002"`
}

// @Summary 查询内置表情与我的收藏
// @Description builtin_items 为 36 个内置表情，依次展示脸部表情、手势和其他表情，编号与展示位置无关。items 为按添加时间倒序排列的个人收藏（最多 300 个）。
// @Description url 为原图，thumbnail_url 为最长边 128px 的静态封面。首帧近乎透明时选用更清晰的合成帧。小静图复用原图地址，尚未补齐的历史表情可能不含此字段。
// @Tags 客户端表情
// @Produce json
// @Success 200 {object} successEnvelope{data=sticker.List}
// @Failure 401,500 {object} errorEnvelope
// @Security BearerAuth
// @Security CookieAuth
// @Router /api/client/me/stickers [get]
func (a *StickerAPI) list(c echo.Context) error {
	user, _ := CurrentAccount(c)
	list, err := a.service.List(c.Request().Context(), user.ID)
	if err != nil {
		return writeStickerError(c, err)
	}
	return writeSuccess(c, http.StatusOK, list)
}

// @Summary 添加已有表情或上传新表情
// @Description application/json 提交 {"sticker_id":"builtin:0002"} 或自定义 UUID，重复收藏不改变顺序。
// @Description multipart/form-data 必填 file（静态或动态 WebP，最大 512 KiB，宽高各不超过 512px）和 name（1 至 32 个字符）。每次上传创建新资源，图片公开、长期保存，删除收藏不删除图片。
// @Description 动图按各帧实际编码宽度 × 高度求和，上限 33,554,432 像素（512 × 512 全画幅最多 128 帧）。超限返回 HTTP 413，错误码 sticker_animation_too_large。
// @Tags 客户端表情
// @Accept json,mpfd
// @Produce json
// @Param body body addStickerRequest false "仅 JSON：收藏已有表情"
// @x-multipart-fields {"name":{"type":"string","required":true,"maxLength":32},"file":{"type":"file","required":true,"contentType":"image/webp","maxBytes":524288,"maxWidth":512,"maxHeight":512,"maxAnimationPixels":33554432}}
// @Success 200 {object} successEnvelope{data=sticker.Sticker} "收藏已有表情"
// @Success 201 {object} successEnvelope{data=sticker.Sticker} "上传并收藏新表情"
// @Failure 400,401,404,409,415,500 {object} errorEnvelope
// @Failure 413 {object} errorEnvelope "request_too_large：文件或请求过大；sticker_animation_too_large：动图累计像素超限"
// @Security BearerAuth
// @Security CookieAuth
// @Router /api/client/me/stickers [post]
func (a *StickerAPI) add(c echo.Context) error {
	user, _ := CurrentAccount(c)
	req := c.Request()
	mediaType, _, err := mime.ParseMediaType(req.Header.Get("Content-Type"))
	if err != nil {
		return writeFailure(c, 415, "unsupported_media_type", "请使用 JSON 或 multipart/form-data")
	}
	var item sticker.Sticker
	status := http.StatusOK
	switch mediaType {
	case "application/json":
		req.Body = http.MaxBytesReader(c.Response().Writer, req.Body, 4096)
		var body addStickerRequest
		dec := json.NewDecoder(req.Body)
		dec.DisallowUnknownFields()
		if err := dec.Decode(&body); err != nil {
			return invalidStickerRequest(c, err)
		}
		if err := dec.Decode(new(any)); err != io.EOF {
			return invalidStickerRequest(c, err)
		}
		item, err = a.service.Add(req.Context(), user.ID, body.StickerID)
	case "multipart/form-data":
		req.Body = http.MaxBytesReader(c.Response().Writer, req.Body, sticker.MaxBytes+(32<<10))
		form, parseErr := c.MultipartForm()
		if parseErr != nil {
			return invalidStickerRequest(c, parseErr)
		}
		if len(form.File) != 1 || len(form.File["file"]) != 1 || len(form.Value) != 1 || len(form.Value["name"]) != 1 {
			return invalidStickerRequest(c, nil)
		}
		header := form.File["file"][0]
		if header.Size > sticker.MaxBytes {
			return writeStickerError(c, sticker.ErrTooLarge)
		}
		f, openErr := header.Open()
		if openErr != nil {
			return invalidStickerRequest(c, openErr)
		}
		defer f.Close()
		data, readErr := io.ReadAll(io.LimitReader(f, sticker.MaxBytes+1))
		if readErr != nil {
			return invalidStickerRequest(c, readErr)
		}
		item, err = a.service.Upload(req.Context(), user.ID, form.Value["name"][0], data)
		status = http.StatusCreated
	default:
		return writeFailure(c, 415, "unsupported_media_type", "请使用 JSON 或 multipart/form-data")
	}
	if err != nil {
		return writeStickerError(c, err)
	}
	return writeSuccess(c, status, item)
}

// @Summary 取消个人表情收藏
// @Description 幂等，只删除当前账号的收藏关系，不删除公开资源。
// @Tags 客户端表情
// @Produce json
// @Param id path string true "内置表情 ID 或 UUID"
// @Success 200 {object} successEnvelope
// @Failure 400,401,404,500 {object} errorEnvelope
// @Security BearerAuth
// @Security CookieAuth
// @Router /api/client/me/stickers/{id} [delete]
func (a *StickerAPI) remove(c echo.Context) error {
	user, _ := CurrentAccount(c)
	if err := a.service.Remove(c.Request().Context(), user.ID, c.Param("id")); err != nil {
		return writeStickerError(c, err)
	}
	return writeSuccess(c, http.StatusOK, struct{}{})
}

// @Summary 查询表情详情
// @Description 登录后可按 ID 查询任意表情，返回永久公开的下载地址。
// @Description thumbnail_url 为可选的静态 WebP 缩略图地址；内置表情返回站点相对路径。
// @Tags 客户端表情
// @Produce json
// @Param id path string true "内置表情 ID（如 builtin:0002）或 UUID"
// @Success 200 {object} successEnvelope{data=sticker.Sticker}
// @Failure 400,401,404,500 {object} errorEnvelope
// @Security BearerAuth
// @Security CookieAuth
// @Router /api/client/stickers/{id} [get]
func (a *StickerAPI) get(c echo.Context) error {
	item, err := a.service.Get(c.Request().Context(), c.Param("id"))
	if err != nil {
		return writeStickerError(c, err)
	}
	return writeSuccess(c, http.StatusOK, item)
}

func invalidStickerRequest(c echo.Context, err error) error {
	if err != nil && isRequestBodyTooLarge(err) {
		return writeFailure(c, 413, "request_too_large", "请求内容过大")
	}
	return writeFailure(c, 400, "invalid_request", "表情请求格式错误")
}

func writeStickerError(c echo.Context, err error) error {
	switch {
	case errors.Is(err, sticker.ErrInvalidID), errors.Is(err, sticker.ErrInvalidName), errors.Is(err, sticker.ErrInvalidImage):
		return writeFailure(c, 400, "invalid_request", err.Error())
	case errors.Is(err, sticker.ErrNotFound):
		return writeFailure(c, 404, "not_found", err.Error())
	case errors.Is(err, sticker.ErrFull):
		return writeFailure(c, 409, "sticker_limit_reached", err.Error())
	case errors.Is(err, sticker.ErrTooLarge):
		return writeFailure(c, 413, "request_too_large", err.Error())
	case errors.Is(err, sticker.ErrAnimationTooLarge):
		return writeFailure(c, http.StatusRequestEntityTooLarge, "sticker_animation_too_large", err.Error())
	default:
		return writeFailure(c, 500, "internal_error", "服务端错误")
	}
}
