package document

import (
	"app/internal/store"
	"context"
	"github.com/google/uuid"
	"path"
	"strings"
)

type ImportCommand struct {
	AccountID, SessionID, ProjectID, ParentID, FileName, IdempotencyKey string
	Data                                                                []byte
}

func (s *Service) ImportFile(ctx context.Context, cmd ImportCommand) (Document, error) {
	if !s.provider.Configured() {
		return Document{}, officeUnavailable("该项目尚未启用 Office 文档")
	}
	if err := requireProjectAccess(s.db.WithContext(ctx), cmd.ProjectID, cmd.AccountID, false); err != nil {
		return Document{}, mapLookupError(err)
	}
	if err := s.provider.validateLogin(ctx, s.db, cmd.AccountID, cmd.SessionID); err != nil {
		return Document{}, err
	}
	if _, err := uuid.Parse(cmd.IdempotencyKey); err != nil {
		return Document{}, invalid("Idempotency-Key 必须为 UUID", err)
	}
	ext := strings.ToLower(strings.TrimPrefix(path.Ext(cmd.FileName), "."))
	format, ok := officeFormat(ext)
	if !ok {
		return Document{}, invalid("MagicDoc 不支持该文件格式", nil)
	}
	if len(cmd.Data) == 0 || int64(len(cmd.Data)) > s.provider.cfg.MaxDocumentBytes {
		return Document{}, invalid("文件为空或超过大小限制", nil)
	}
	return s.importExternal(ctx, cmd, ext, format)
}
func (s *ExternalDocumentService) DownloadOriginal(ctx context.Context, userID, documentID string) ([]byte, string, error) {
	if !s.Configured() {
		return nil, "", officeUnavailable("文档服务未配置")
	}
	var doc store.Document
	if err := s.db.WithContext(ctx).First(&doc, "id = ?", documentID).Error; err != nil {
		return nil, "", mapLookupError(err)
	}
	if err := requireProjectAccess(s.db.WithContext(ctx), doc.ProjectID, userID, false); err != nil {
		return nil, "", mapLookupError(err)
	}
	if doc.OriginalObjectKey == "" || doc.OriginalFileType == "" {
		return nil, "", notFound(nil)
	}
	body, err := s.readBlob(ctx, doc.OriginalObjectKey)
	return body, officeFileName(doc.Title, doc.OriginalFileType), err
}
