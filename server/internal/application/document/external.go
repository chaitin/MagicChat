package document

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"path"
	"strings"
	"unicode/utf8"

	"app/internal/store"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type ExternalSeed struct {
	StateSHA256 string          `json:"source_state_sha256"`
	Markdown    *string         `json:"markdown,omitempty"`
	RichContent json.RawMessage `json:"rich_content,omitempty"`
}
type ExternalSession struct {
	DocumentID string `json:"document_id"`
	URL        string `json:"url"`
	RemoteKey  string `json:"remote_key"`
	RemoteAuth bool   `json:"remote_auth"`
}

func (s *ExternalDocumentService) ExternalSourceSnapshot(ctx context.Context, userID, loginID, documentID string) (map[string]any, error) {
	if !s.Configured() {
		return nil, officeUnavailable("独立文档服务尚未配置")
	}
	var doc store.Document
	if err := s.db.WithContext(ctx).First(&doc, "id = ?", documentID).Error; err != nil {
		return nil, mapLookupError(err)
	}
	if err := requireProjectAccess(s.db.WithContext(ctx), doc.ProjectID, userID, false); err != nil {
		return nil, mapLookupError(err)
	}
	if err := s.validateLogin(ctx, s.db, userID, loginID); err != nil {
		return nil, err
	}
	if doc.ContentEngine == nil || *doc.ContentEngine != EngineYjs {
		return nil, officeConflict("文档不需要 Yjs 正文迁移")
	}
	var state store.DocumentCollabState
	if err := s.db.WithContext(ctx).First(&state, "document_id = ?", documentID).Error; err != nil {
		return nil, mapLookupError(err)
	}
	return map[string]any{"document_id": doc.ID, "document_type": doc.DocumentType, "state": state.YDocState, "source_state_sha256": digest(state.YDocState)}, nil
}

// MagicDoc's current studio API is an unauthenticated local-workspace API.
// Keep that boundary explicit: this adapter checks MagicChat access, but does
// not claim to authenticate a caller who opens the external studio directly.
func (s *ExternalDocumentService) remote(ctx context.Context, method, resource, contentType string, body io.Reader) ([]byte, error) {
	origin := s.cfg.ExternalURL
	req, err := http.NewRequestWithContext(ctx, method, origin+resource, body)
	if err != nil {
		return nil, err
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	// Neither MagicChat cookies nor access tokens cross this boundary.
	client := *s.http
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	res, err := client.Do(req)
	if err != nil {
		return nil, officeUnavailable("无法连接独立 MagicDoc 服务")
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, s.cfg.MaxDocumentBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > s.cfg.MaxDocumentBytes {
		return nil, officeUnavailable("MagicDoc 响应超过大小限制")
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return nil, officeUnavailable(fmt.Sprintf("MagicDoc 请求失败（HTTP %d）", res.StatusCode))
	}
	return data, nil
}

func (s *ExternalDocumentService) uploadRemote(ctx context.Context, name string, data []byte, documentID string) (string, error) {
	// Office filenames are deterministic. Reopening a document never reuploads
	// the initial snapshot over the file that collaborators are editing.
	var listing []struct {
		Title string `json:"title"`
	}
	raw, err := s.remote(ctx, "GET", "/example/files/", "", nil)
	if err != nil {
		return "", err
	}
	if json.Unmarshal(raw, &listing) != nil || listing == nil {
		return "", officeUnavailable("MagicDoc 文件列表格式无效")
	}
	for _, file := range listing {
		if documentID != "" && isExternalCreationFile(file.Title, documentID) && file.Title != name {
			return "", officeConflict("远端文件的创建源快照不匹配，请核对并恢复迁移数据")
		}
	}
	for _, file := range listing {
		if file.Title == "" || strings.ContainsAny(file.Title, "/\\\r\n") {
			return "", officeUnavailable("MagicDoc 文件列表格式无效")
		}
	}
	for _, file := range listing {
		if file.Title == name {
			return name, nil
		}
	}
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	part, err := writer.CreateFormFile("uploadedFile", name)
	if err != nil {
		return "", err
	}
	if _, err = part.Write(data); err != nil {
		return "", err
	}
	writer.Close()
	raw, err = s.remote(ctx, "POST", "/example/upload", writer.FormDataContentType(), &body)
	if err != nil {
		return "", err
	}
	var out struct {
		Filename string `json:"filename"`
		Error    string `json:"error"`
	}
	if json.Unmarshal(raw, &out) != nil || out.Filename == "" || out.Error != "" || strings.ContainsAny(out.Filename, "/\\\r\n") {
		return "", officeUnavailable("MagicDoc 未返回有效文件名")
	}
	return out.Filename, nil
}

func (s *ExternalDocumentService) ExternalSession(ctx context.Context, userID, loginID, documentID string, seed ExternalSeed) (ExternalSession, error) {
	var result ExternalSession
	if !s.Configured() {
		return result, officeUnavailable("独立文档服务尚未配置")
	}
	if int64(len(seed.RichContent)) > s.cfg.MaxDocumentBytes {
		return result, invalid("迁移文件超过大小限制", nil)
	}
	if _, err := uuid.Parse(documentID); err != nil {
		return result, invalid("文档 ID 格式错误", err)
	}
	// Most opens already have a stable binding: authorization and a read are
	// sufficient and do not contend with directory metadata writes.
	var existing store.Document
	db := s.db.WithContext(ctx)
	if err := db.First(&existing, "id = ?", documentID).Error; err != nil {
		return result, mapLookupError(err)
	}
	projectErr := requireProjectAccess(db, existing.ProjectID, userID, false)
	if projectErr != nil && !errors.Is(projectErr, gorm.ErrRecordNotFound) {
		return result, mapLookupError(projectErr)
	}
	if err := s.validateLogin(ctx, db, userID, loginID); err != nil {
		return result, err
	}
	var bound store.DocumentExternalBinding
	if err := db.First(&bound, "document_id = ?", documentID).Error; err == nil {
		if bound.ServiceURL != s.cfg.ExternalURL {
			return result, officeConflict("文档绑定到其他 MagicDoc 服务，请先迁移数据")
		}
		return s.externalURL(existing, bound.RemoteKey), nil
	} else if !errors.Is(err, gorm.ErrRecordNotFound) {
		return result, err
	}
	if projectErr != nil {
		return result, notFound(nil)
	}
	err := s.withBindingLock(ctx, documentID, func(db *gorm.DB) error {
		tx := db.WithContext(ctx)
		var doc store.Document
		if err := tx.First(&doc, "id = ?", documentID).Error; err != nil {
			return mapLookupError(err)
		}
		if err := requireProjectAccess(tx, doc.ProjectID, userID, false); err != nil {
			return mapLookupError(err)
		}
		if err := s.validateLogin(ctx, tx, userID, loginID); err != nil {
			return err
		}
		if doc.Kind != KindDocument || doc.DocumentType == nil {
			return invalid("该节点不是文档", nil)
		}
		var binding store.DocumentExternalBinding
		err := tx.First(&binding, "document_id = ?", documentID).Error
		if err == nil {
			if binding.ServiceURL != s.cfg.ExternalURL {
				return officeConflict("文档绑定到其他 MagicDoc 服务，请先迁移数据")
			}
			result = s.externalURL(doc, binding.RemoteKey)
			return nil
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		fingerprint, err := externalSourceFingerprint(tx, doc)
		if err != nil {
			return err
		}
		data, ext, err := s.externalSource(ctx, tx, doc, seed)
		if err != nil {
			return err
		}
		// Keep the creation fingerprint in the remote name, where it survives a
		// failed local commit. Compare the original seed, never current remote
		// bytes: collaborators may already have edited the recovered file.
		creationFingerprint := digest(s.marshal([]string{fingerprint.creation, ext, digest(data)}))
		var key string
		if ext == "rich" {
			key, err = s.createRemoteRich(ctx, doc, data, creationFingerprint)
			if err != nil {
				return err
			}
		} else if ext == "md" {
			if len(data) > 2<<20 || !utf8.Valid(data) {
				return invalid("MagicDoc Markdown 要求 UTF-8 且不超过 2 MiB", nil)
			}
			name := externalCreationFileName(doc.ID, creationFingerprint, "md")
			// Reconcile an earlier successful create if the local transaction failed.
			raw, err := s.remote(ctx, "GET", "/studio/api/markdown/", "", nil)
			if err != nil {
				return err
			}
			var existing []struct {
				ID   string `json:"id"`
				Name string `json:"name"`
			}
			if json.Unmarshal(raw, &existing) != nil || existing == nil {
				return officeUnavailable("MagicDoc Markdown 列表格式无效")
			}
			for _, item := range existing {
				if isExternalCreationFile(item.Name, doc.ID) && item.Name != name {
					return officeConflict("远端 Markdown 的创建源快照不匹配，请核对并恢复迁移数据")
				}
			}
			for _, item := range existing {
				if item.Name == name {
					if !validRichID(item.ID) {
						return officeUnavailable("MagicDoc Markdown 文档 ID 无效")
					}
					key = "md:" + item.ID
					break
				}
			}
			if key == "" {
				raw, _ := json.Marshal(map[string]any{"name": name, "text": string(data)})
				raw, err = s.remote(ctx, "POST", "/studio/api/markdown/", "application/json", bytes.NewReader(raw))
				if err != nil {
					return err
				}
				var out struct {
					ID string `json:"id"`
				}
				if json.Unmarshal(raw, &out) != nil || len(out.ID) != 32 || strings.Trim(out.ID, "0123456789abcdef") != "" {
					return officeUnavailable("MagicDoc Markdown 创建失败")
				}
				key = "md:" + out.ID
			}
		} else {
			key, err = s.uploadRemote(ctx, externalCreationFileName(doc.ID, creationFingerprint, ext), data, doc.ID)
			if err != nil {
				return err
			}
		}
		return tx.Transaction(func(commit *gorm.DB) error {
			var current store.Document
			if err := commit.Clauses(clause.Locking{Strength: "UPDATE"}).First(&current, "id = ?", documentID).Error; err != nil {
				return mapLookupError(err)
			}
			if err := requireProjectAccess(commit, current.ProjectID, userID, false); err != nil {
				return mapLookupError(err)
			}
			if err := s.validateLogin(ctx, commit, userID, loginID); err != nil {
				return err
			}
			latest, err := externalSourceFingerprint(commit, current)
			if err != nil {
				return err
			}
			if latest.snapshot != fingerprint.snapshot {
				return officeConflict("文档在打开期间发生变化，请重试")
			}
			binding = store.DocumentExternalBinding{DocumentID: doc.ID, ServiceURL: s.cfg.ExternalURL, RemoteKey: key, SourceSHA256: digest(data), CreatedAt: s.now()}
			if err := commit.Create(&binding).Error; err != nil {
				return err
			}
			if err := commit.Model(&doc).Updates(map[string]any{"content_engine": EngineExternal, "file_type": ext, "content_epoch": gorm.Expr("content_epoch + 1")}).Error; err != nil {
				return err
			}
			result = s.externalURL(doc, key)
			return nil
		})
	})
	if err != nil {
		var domain *Error
		if errors.As(err, &domain) {
			return result, err
		}
		return result, internalError(err)
	}
	return result, nil
}

func (s *ExternalDocumentService) externalURL(doc store.Document, key string) ExternalSession {
	field := "file"
	value := key
	if strings.HasPrefix(key, "md:") {
		field = "md"
		value = strings.TrimPrefix(key, "md:")
	}
	if strings.HasPrefix(key, "rich:") {
		field = "doc"
		value = strings.TrimPrefix(key, "rich:")
	}
	return ExternalSession{DocumentID: doc.ID, RemoteKey: key, URL: s.cfg.ExternalURL + "/studio/?" + url.Values{field: {value}}.Encode(), RemoteAuth: false}
}

func (s *ExternalDocumentService) externalSource(ctx context.Context, tx *gorm.DB, doc store.Document, seed ExternalSeed) ([]byte, string, error) {
	if doc.ContentEngine != nil && *doc.ContentEngine == EngineMagicDoc {
		var content store.DocumentOfficeContent
		if err := tx.First(&content, "document_id = ?", doc.ID).Error; err != nil {
			return nil, "", err
		}
		// The legacy worker must finish accepted edits before moving the authority.
		if content.CurrentSessionID != nil {
			var room store.DocumentOfficeSession
			if err := tx.First(&room, "id = ?", *content.CurrentSessionID).Error; err != nil {
				return nil, "", err
			}
			format, known := officeFormat(documentFileType(doc))
			readOnly := known && !format.Editable && (room.State == "opening" || room.State == "active")
			if room.State != "sealed" && !readOnly {
				return nil, "", officeConflict("请先关闭旧编辑会话并等待文件保存后再迁移")
			}
		}
		var revision store.DocumentOfficeRevision
		if err := tx.First(&revision, "id = ?", content.CurrentRevisionID).Error; err != nil {
			return nil, "", err
		}
		data, err := s.readBlob(ctx, revision.ObjectKey)
		return data, documentFileType(doc), err
	}
	if doc.ContentEngine != nil && *doc.ContentEngine == EngineYjs {
		var state store.DocumentCollabState
		err := tx.First(&state, "document_id = ?", doc.ID).Error
		if err == nil {
			if seed.StateSHA256 != digest(state.YDocState) {
				return nil, "", officeConflict("已有协作文档需要先导出最新正文再迁移")
			}
			if *doc.DocumentType == "markdown" && seed.Markdown != nil {
				return []byte(*seed.Markdown), "md", nil
			}
			if *doc.DocumentType == "document" && len(seed.RichContent) > 0 {
				if err := validateRichContent(seed.RichContent); err != nil {
					return nil, "", err
				}
				return seed.RichContent, "rich", nil
			}
			return nil, "", invalid("缺少迁移正文", nil)
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, "", err
		}
	}
	if doc.OriginalObjectKey != "" {
		data, err := s.readBlob(ctx, doc.OriginalObjectKey)
		return data, doc.OriginalFileType, err
	}
	if *doc.DocumentType == "markdown" {
		return []byte(doc.InitialMarkdown), "md", nil
	}
	if *doc.DocumentType == "document" {
		return []byte(`{"type":"doc","content":[{"type":"paragraph"}]}`), "rich", nil
	}
	ext := defaultFileType(*doc.DocumentType)
	data, err := blankOffice(ext)
	return data, ext, err
}

func (s *Service) importExternal(ctx context.Context, cmd ImportCommand, ext string, format OfficeFormat) (Document, error) {
	if ext == "md" && (!utf8.Valid(cmd.Data) || len(cmd.Data) > 2<<20) {
		return Document{}, invalid("MagicDoc Markdown 要求 UTF-8 且不超过 2 MiB", nil)
	}
	id := uuid.NewSHA1(uuid.NameSpaceOID, []byte("external-import:"+cmd.AccountID+":"+cmd.SessionID+":"+cmd.ProjectID+":"+cmd.IdempotencyKey)).String()
	key := "documents/" + id + "/originals/" + digest(cmd.Data) + "." + ext
	return s.Create(ctx, CreateCommand{AccountID: cmd.AccountID, SessionID: cmd.SessionID, ProjectID: cmd.ProjectID, IdempotencyKey: cmd.IdempotencyKey, Kind: Field[string]{Present: true, Value: KindDocument}, DocumentType: Field[string]{Present: true, Value: format.DocumentType}, Title: Field[string]{Present: true, Value: strings.TrimSuffix(path.Base(cmd.FileName), path.Ext(cmd.FileName))}, ParentID: Field[string]{Present: cmd.ParentID != "", Value: cmd.ParentID}, importID: id, importType: ext, originalType: ext, originalKey: key, importData: cmd.Data})
}

func (s *ExternalDocumentService) ExternalDownload(ctx context.Context, userID, documentID string) ([]byte, string, error) {
	var doc store.Document
	if err := s.db.WithContext(ctx).First(&doc, "id = ?", documentID).Error; err != nil {
		return nil, "", mapLookupError(err)
	}
	if err := requireProjectAccess(s.db.WithContext(ctx), doc.ProjectID, userID, false); err != nil {
		return nil, "", mapLookupError(err)
	}
	var binding store.DocumentExternalBinding
	if err := s.db.WithContext(ctx).First(&binding, "document_id = ?", documentID).Error; err != nil {
		if !errors.Is(err, gorm.ErrRecordNotFound) || doc.ContentEngine == nil || *doc.ContentEngine != EngineExternal {
			return nil, "", mapLookupError(err)
		}
		// Before the first editor open, the local seed remains authoritative.
		// Export it without creating a remote binding or requiring write access.
		data, ext, err := s.externalSource(ctx, s.db.WithContext(ctx), doc, ExternalSeed{})
		if err != nil {
			return nil, "", err
		}
		if ext == "rich" {
			data, err = json.Marshal(map[string]any{"name": doc.Title, "icon": "", "content": json.RawMessage(data)})
			ext = "json"
		}
		return data, officeFileName(doc.Title, ext), err
	}
	if binding.ServiceURL != s.cfg.ExternalURL {
		return nil, "", officeConflict("文档服务地址已变更")
	}
	if strings.HasPrefix(binding.RemoteKey, "rich:") {
		data, err := s.remote(ctx, "GET", "/studio/api/documents/"+url.PathEscape(strings.TrimPrefix(binding.RemoteKey, "rich:")), "", nil)
		return data, officeFileName(doc.Title, "json"), err
	}
	if strings.HasPrefix(binding.RemoteKey, "md:") {
		raw, err := s.remote(ctx, "GET", "/studio/api/markdown/"+url.PathEscape(strings.TrimPrefix(binding.RemoteKey, "md:")), "", nil)
		if err != nil {
			return nil, "", err
		}
		var out struct {
			Text string `json:"text"`
		}
		if json.Unmarshal(raw, &out) != nil {
			return nil, "", officeUnavailable("Markdown 正文响应无效")
		}
		return []byte(out.Text), officeFileName(doc.Title, "md"), nil
	}
	raw, err := s.remote(ctx, "GET", "/example/editor?"+url.Values{"fileName": {binding.RemoteKey}}.Encode(), "", nil)
	if err != nil {
		return nil, "", err
	}
	var config struct {
		EditorConfig struct {
			Embedded struct {
				SaveURL string `json:"saveUrl"`
			} `json:"embedded"`
		} `json:"editorConfig"`
	}
	marker := bytes.Index(raw, []byte("config = {"))
	if marker < 0 || json.NewDecoder(bytes.NewReader(raw[marker+len("config = "):])).Decode(&config) != nil {
		return nil, "", officeUnavailable("MagicDoc 文件配置无效")
	}
	u, err := url.Parse(config.EditorConfig.Embedded.SaveURL)
	if err != nil || strings.ReplaceAll(u.Path, "//", "/") != "/example/download" || u.Query().Get("fileName") != binding.RemoteKey {
		return nil, "", officeUnavailable("MagicDoc 下载地址无效")
	}
	// Consume the remote host's signed download URL without evaluating HTML.
	// Only the exact download path/query is resolved against the configured origin.
	data, err := s.remote(ctx, "GET", "/example/download?"+u.RawQuery, "", nil)
	return data, officeFileName(doc.Title, strings.TrimPrefix(path.Ext(binding.RemoteKey), ".")), err
}
