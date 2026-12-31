package client

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"time"

	"app/internal/application/document"

	"github.com/labstack/echo/v4"
)

type DocumentAPI struct {
	documents document.ClientService
	resolve   func(context.Context) (document.ClientService, error)
}

type documentOptionalString struct {
	Present bool
	Null    bool
	Value   string
}

type documentOptionalInt64 struct {
	Present bool
	Null    bool
	Value   int64
}

type createDocumentRequest struct {
	Kind         documentOptionalString `json:"kind" swaggertype:"string" enums:"document,folder" binding:"required"`
	DocumentType documentOptionalString `json:"document_type" swaggertype:"string" enums:"document,markdown,spreadsheet,presentation,pdf,diagram" extensions:"x-nullable"`
	Title        documentOptionalString `json:"title" swaggertype:"string" binding:"required"`
	ParentID     documentOptionalString `json:"parent_id" swaggertype:"string" extensions:"x-nullable"`
}

type updateDocumentRequest struct {
	ExpectedVersion *int64                 `json:"expected_version"`
	Title           documentOptionalString `json:"title" swaggertype:"string"`
	ParentID        documentOptionalString `json:"parent_id" swaggertype:"string" extensions:"x-nullable"`
	SortOrder       documentOptionalInt64  `json:"sort_order" swaggertype:"integer" format:"int64"`
}

type moveDocumentRequest struct {
	ParentID documentOptionalString `json:"parent_id" swaggertype:"string" extensions:"x-nullable" binding:"required"`
	Index    documentOptionalInt64  `json:"index" swaggertype:"integer" format:"int64" binding:"required"`
}

type documentResponse struct {
	ExternalService  bool                  `json:"external_service"`
	SharedOnly       bool                  `json:"shared_only"`
	FileType         string                `json:"file_type"`
	OriginalFileType string                `json:"original_file_type,omitempty"`
	ContentEngine    *string               `json:"content_engine"`
	ContentEpoch     int64                 `json:"content_epoch"`
	MetadataVersion  int64                 `json:"metadata_version"`
	ID               string                `json:"id"`
	ProjectID        string                `json:"project_id"`
	ParentID         *string               `json:"parent_id" extensions:"x-nullable"`
	Kind             string                `json:"kind" enums:"document,folder"`
	DocumentType     *string               `json:"document_type" extensions:"x-nullable"`
	Title            string                `json:"title"`
	SortOrder        int64                 `json:"sort_order"`
	SchemaVersion    int                   `json:"schema_version"`
	Creator          projectUserResponse   `json:"creator"`
	UpdatedBy        projectUserResponse   `json:"updated_by"`
	Contributors     []projectUserResponse `json:"contributors"`
	ContributorCount int                   `json:"contributor_count"`
	CreatedAt        time.Time             `json:"created_at"`
	UpdatedAt        time.Time             `json:"updated_at"`
}

type documentListResponse struct {
	Documents []documentResponse `json:"documents"`
}

type deleteDocumentResponse struct {
	DocumentID   string `json:"document_id"`
	DeletedCount int64  `json:"deleted_count"`
}

func NewDocumentAPI(documents document.ClientService, resolve ...func(context.Context) (document.ClientService, error)) *DocumentAPI {
	a := &DocumentAPI{documents: documents}
	if len(resolve) > 0 {
		a.resolve = resolve[0]
	}
	return a
}
func (a *DocumentAPI) handler(method func(*DocumentAPI, echo.Context) error) echo.HandlerFunc {
	return func(c echo.Context) error {
		current := *a
		if a.resolve != nil {
			service, err := a.resolve(c.Request().Context())
			if err != nil {
				return writeFailure(c, 503, "service_unavailable", "无法读取文档服务配置")
			}
			current.documents = service
		}
		return method(&current, c)
	}
}

func (a *DocumentAPI) RegisterRoutes(group *echo.Group) {
	group.GET("/projects/:project_id/documents", a.handler((*DocumentAPI).list))
	group.POST("/projects/:project_id/documents", a.handler((*DocumentAPI).create))
	group.GET("/documents/formats", func(c echo.Context) error { return writeSuccess(c, 200, document.OfficeFormats()) })
	group.POST("/projects/:project_id/documents/import", a.handler((*DocumentAPI).importFile))
	group.GET("/documents/:document_id", a.handler((*DocumentAPI).get))
	group.PATCH("/documents/:document_id", a.handler((*DocumentAPI).update))
	group.POST("/documents/:document_id/move", a.handler((*DocumentAPI).move))
	group.DELETE("/documents/:document_id", a.handler((*DocumentAPI).delete))
}

// list godoc
//
// @Summary 列出项目文档
// @Description 返回项目内未删除的文档和目录节点，前端可根据 parent_id 构建目录树。
// @Tags 客户端文档
// @Produce json
// @Param project_id path string true "项目 ID"
// @Success 200 {object} successEnvelope{data=documentListResponse}
// @Failure 400 {object} errorEnvelope
// @Failure 401 {object} errorEnvelope
// @Failure 404 {object} errorEnvelope
// @Failure 500 {object} errorEnvelope
// @Security BearerAuth
// @Security CookieAuth
// @Router /api/client/projects/{project_id}/documents [get]
func (a *DocumentAPI) list(c echo.Context) error {
	current, ok := CurrentAccount(c)
	if !ok {
		return writeFailure(c, http.StatusInternalServerError, string(document.CodeInternal), "服务端错误")
	}
	values, err := a.documents.List(c.Request().Context(), document.ListCommand{
		AccountID: current.ID, ProjectID: c.Param("project_id"),
	})
	if err != nil {
		return writeDocumentError(c, err)
	}
	result := make([]documentResponse, 0, len(values))
	for _, value := range values {
		result = append(result, newDocumentResponse(value))
	}
	return writeSuccess(c, http.StatusOK, documentListResponse{Documents: result})
}

// create godoc
//
// @Summary 创建文档或目录
// @Description 在项目根目录或指定父目录下创建文字文档、电子表格、演示文稿、Markdown 文档或目录；document_type 省略时默认为 document。
// @Tags 客户端文档
// @Accept json
// @Produce json
// @Param project_id path string true "项目 ID"
// @Param body body createDocumentRequest true "文档信息"
// @Success 201 {object} successEnvelope{data=documentResponse}
// @Failure 400 {object} errorEnvelope
// @Failure 401 {object} errorEnvelope
// @Failure 404 {object} errorEnvelope
// @Failure 500 {object} errorEnvelope
// @Security BearerAuth
// @Security CookieAuth
// @Router /api/client/projects/{project_id}/documents [post]
func (a *DocumentAPI) create(c echo.Context) error {
	current, ok := CurrentAccount(c)
	if !ok {
		return writeFailure(c, http.StatusInternalServerError, string(document.CodeInternal), "服务端错误")
	}
	var req createDocumentRequest
	if err := decodeStrictJSON(c, &req); err != nil {
		return writeFailure(c, http.StatusBadRequest, string(document.CodeInvalidRequest), "请求格式错误")
	}
	session, _ := CurrentAccountSession(c)
	value, err := a.documents.Create(c.Request().Context(), document.CreateCommand{
		SessionID: session.ID, IdempotencyKey: c.Request().Header.Get("Idempotency-Key"),
		AccountID:    current.ID,
		ProjectID:    c.Param("project_id"),
		Kind:         documentStringField(req.Kind),
		DocumentType: documentStringField(req.DocumentType),
		Title:        documentStringField(req.Title),
		ParentID:     documentStringField(req.ParentID),
	})
	if err != nil {
		return writeDocumentError(c, err)
	}
	return writeSuccess(c, http.StatusCreated, newDocumentResponse(value))
}

// get godoc
//
// @Summary 获取文档节点
// @Tags 客户端文档
// @Produce json
// @Param document_id path string true "文档 ID"
// @Success 200 {object} successEnvelope{data=documentResponse}
// @Failure 400 {object} errorEnvelope
// @Failure 401 {object} errorEnvelope
// @Failure 404 {object} errorEnvelope
// @Failure 500 {object} errorEnvelope
// @Security BearerAuth
// @Security CookieAuth
// @Router /api/client/documents/{document_id} [get]
func (a *DocumentAPI) get(c echo.Context) error {
	current, ok := CurrentAccount(c)
	if !ok {
		return writeFailure(c, http.StatusInternalServerError, string(document.CodeInternal), "服务端错误")
	}
	value, err := a.documents.Get(c.Request().Context(), document.GetCommand{
		AccountID: current.ID, DocumentID: c.Param("document_id"),
	})
	if err != nil {
		return writeDocumentError(c, err)
	}
	return writeSuccess(c, http.StatusOK, newDocumentResponse(value))
}

// update godoc
//
// @Summary 更新文档节点
// @Description 重命名目录或更新节点字段；文档标题必须通过协作服务修改，移动操作推荐使用原子 move 接口。
// @Tags 客户端文档
// @Accept json
// @Produce json
// @Param document_id path string true "文档 ID"
// @Param body body updateDocumentRequest true "更新信息"
// @Success 200 {object} successEnvelope{data=documentResponse}
// @Failure 400 {object} errorEnvelope
// @Failure 401 {object} errorEnvelope
// @Failure 404 {object} errorEnvelope
// @Failure 500 {object} errorEnvelope
// @Security BearerAuth
// @Security CookieAuth
// @Router /api/client/documents/{document_id} [patch]
func (a *DocumentAPI) update(c echo.Context) error {
	current, ok := CurrentAccount(c)
	if !ok {
		return writeFailure(c, http.StatusInternalServerError, string(document.CodeInternal), "服务端错误")
	}
	var req updateDocumentRequest
	if err := decodeStrictJSON(c, &req); err != nil {
		return writeFailure(c, http.StatusBadRequest, string(document.CodeInvalidRequest), "请求格式错误")
	}
	value, err := a.documents.Update(c.Request().Context(), document.UpdateCommand{
		ExpectedVersion: req.ExpectedVersion, AccountID: current.ID,
		DocumentID: c.Param("document_id"),
		Title:      documentStringField(req.Title),
		ParentID:   documentStringField(req.ParentID),
		SortOrder:  documentInt64Field(req.SortOrder),
	})
	if err != nil {
		return writeDocumentError(c, err)
	}
	return writeSuccess(c, http.StatusOK, newDocumentResponse(value))
}

// move godoc
//
// @Summary 移动文档节点
// @Description 在单个事务中移动文档或目录，并重新排列源目录与目标目录的同级节点。
// @Tags 客户端文档
// @Accept json
// @Produce json
// @Param document_id path string true "文档 ID"
// @Param body body moveDocumentRequest true "移动信息"
// @Success 200 {object} successEnvelope{data=documentResponse}
// @Failure 400 {object} errorEnvelope
// @Failure 401 {object} errorEnvelope
// @Failure 404 {object} errorEnvelope
// @Failure 500 {object} errorEnvelope
// @Security BearerAuth
// @Security CookieAuth
// @Router /api/client/documents/{document_id}/move [post]
func (a *DocumentAPI) move(c echo.Context) error {
	current, ok := CurrentAccount(c)
	if !ok {
		return writeFailure(c, http.StatusInternalServerError, string(document.CodeInternal), "服务端错误")
	}
	var req moveDocumentRequest
	if err := decodeStrictJSON(c, &req); err != nil || !req.ParentID.Present || !req.Index.Present {
		return writeFailure(c, http.StatusBadRequest, string(document.CodeInvalidRequest), "请求格式错误")
	}
	value, err := a.documents.Move(c.Request().Context(), document.MoveCommand{
		AccountID: current.ID, DocumentID: c.Param("document_id"),
		ParentID: documentStringField(req.ParentID), Index: req.Index.Value,
	})
	if err != nil {
		return writeDocumentError(c, err)
	}
	return writeSuccess(c, http.StatusOK, newDocumentResponse(value))
}

// delete godoc
//
// @Summary 删除文档节点
// @Description 软删除文档；删除目录时递归软删除全部子节点。
// @Tags 客户端文档
// @Produce json
// @Param document_id path string true "文档 ID"
// @Success 200 {object} successEnvelope{data=deleteDocumentResponse}
// @Failure 400 {object} errorEnvelope
// @Failure 401 {object} errorEnvelope
// @Failure 404 {object} errorEnvelope
// @Failure 500 {object} errorEnvelope
// @Security BearerAuth
// @Security CookieAuth
// @Router /api/client/documents/{document_id} [delete]
func (a *DocumentAPI) delete(c echo.Context) error {
	current, ok := CurrentAccount(c)
	if !ok {
		return writeFailure(c, http.StatusInternalServerError, string(document.CodeInternal), "服务端错误")
	}
	result, err := a.documents.Delete(c.Request().Context(), document.GetCommand{
		AccountID: current.ID, DocumentID: c.Param("document_id"),
	})
	if err != nil {
		return writeDocumentError(c, err)
	}
	return writeSuccess(c, http.StatusOK, deleteDocumentResponse{
		DocumentID: result.DocumentID, DeletedCount: result.DeletedCount,
	})
}

func (value *documentOptionalString) UnmarshalJSON(raw []byte) error {
	value.Present = true
	if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		value.Null = true
		return nil
	}
	return json.Unmarshal(raw, &value.Value)
}

func (value *documentOptionalInt64) UnmarshalJSON(raw []byte) error {
	value.Present = true
	if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		value.Null = true
		return nil
	}
	return json.Unmarshal(raw, &value.Value)
}

func documentStringField(value documentOptionalString) document.Field[string] {
	return document.Field[string]{Present: value.Present, Null: value.Null, Value: value.Value}
}

func documentInt64Field(value documentOptionalInt64) document.Field[int64] {
	return document.Field[int64]{Present: value.Present, Null: value.Null, Value: value.Value}
}

func newDocumentResponse(value document.Document) documentResponse {
	contributors := make([]projectUserResponse, 0, len(value.Contributors))
	for _, contributor := range value.Contributors {
		contributors = append(contributors, projectUserResponse{
			ID: contributor.ID, Name: contributor.Name, Nickname: contributor.Nickname, Avatar: contributor.Avatar,
		})
	}
	return documentResponse{
		ExternalService: value.ExternalService,
		SharedOnly:      value.SharedOnly,
		ID:              value.ID, ProjectID: value.ProjectID, ParentID: value.ParentID, Kind: value.Kind,
		FileType: value.FileType, OriginalFileType: value.OriginalFileType, DocumentType: value.DocumentType, Title: value.Title, SortOrder: value.SortOrder, SchemaVersion: value.SchemaVersion, ContentEngine: value.ContentEngine, ContentEpoch: value.ContentEpoch, MetadataVersion: value.MetadataVersion,
		Creator: documentUserResponse(value.Creator), UpdatedBy: documentUserResponse(value.UpdatedBy),
		Contributors: contributors, ContributorCount: len(contributors),
		CreatedAt: value.CreatedAt, UpdatedAt: value.UpdatedAt,
	}
}

func documentUserResponse(value document.UserSummary) projectUserResponse {
	return projectUserResponse{ID: value.ID, Name: value.Name, Nickname: value.Nickname, Avatar: value.Avatar}
}

func writeDocumentError(c echo.Context, err error) error {
	status := http.StatusInternalServerError
	switch document.ErrorCodeOf(err) {
	case document.CodeInvalidRequest:
		status = http.StatusBadRequest
	case document.CodeNotFound:
		status = http.StatusNotFound
	case document.CodeConflict:
		status = http.StatusConflict
	case document.CodeServiceUnavailable:
		status = http.StatusServiceUnavailable
		c.Response().Header().Set("Retry-After", "2")
	}
	return writeFailure(c, status, string(document.ErrorCodeOf(err)), document.ErrorMessage(err))
}

func (a *DocumentAPI) importFile(c echo.Context) error {
	session, ok := CurrentAccountSession(c)
	if !ok {
		return writeFailure(c, 401, "unauthorized", "请登录")
	}
	importer, ok := a.documents.(interface {
		ImportFile(context.Context, document.ImportCommand) (document.Document, error)
	})
	if !ok {
		return writeFailure(c, 503, "service_unavailable", "文件导入暂不可用")
	}
	c.Request().Body = http.MaxBytesReader(c.Response(), c.Request().Body, 201<<20)
	file, err := c.FormFile("file")
	if err != nil {
		return writeFailure(c, 400, "invalid_request", "请选择文件")
	}
	if c.Request().MultipartForm != nil {
		defer c.Request().MultipartForm.RemoveAll()
	}
	if file.Size > 200<<20 {
		return writeFailure(c, 400, "invalid_request", "文件超过大小限制")
	}
	body, err := file.Open()
	if err != nil {
		return writeFailure(c, 400, "invalid_request", "无法读取文件")
	}
	defer body.Close()
	data, err := io.ReadAll(io.LimitReader(body, 200<<20+1))
	if err != nil {
		return writeFailure(c, 400, "invalid_request", "无法读取文件")
	}
	value, err := importer.ImportFile(c.Request().Context(), document.ImportCommand{AccountID: session.Account.ID, SessionID: session.ID, ProjectID: c.Param("project_id"), ParentID: c.FormValue("parent_id"), FileName: file.Filename, IdempotencyKey: c.Request().Header.Get("Idempotency-Key"), Data: data})
	if err != nil {
		return writeDocumentError(c, err)
	}
	return writeSuccess(c, 201, newDocumentResponse(value))
}
