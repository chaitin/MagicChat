package document

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"strings"

	"app/internal/store"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func validateRichContent(data []byte) error {
	var root struct {
		Type    string            `json:"type"`
		Content []json.RawMessage `json:"content"`
	}
	if len(data) > 16<<20 || json.Unmarshal(data, &root) != nil || root.Type != "doc" || root.Content == nil {
		return invalid("富文本正文格式无效或超过 16 MiB", nil)
	}
	return nil
}

func (s *ExternalDocumentService) createRemoteRich(ctx context.Context, doc store.Document, content []byte, fingerprint string) (string, error) {
	if err := validateRichContent(content); err != nil {
		return "", err
	}
	// Keep the source marker stable across title edits and below the studio's
	// 160-character name limit. Unbound files without a fingerprint need explicit
	// recovery; their name alone cannot prove which source created them.
	suffix := " [" + doc.ID + ":" + fingerprint + "]"
	name := string([]rune(doc.Title)[:min(len([]rune(doc.Title)), 160-len(suffix))]) + suffix
	raw, err := s.remote(ctx, "GET", "/studio/api/documents/", "", nil)
	if err != nil {
		return "", err
	}
	var existing []struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	}
	if json.Unmarshal(raw, &existing) != nil || existing == nil {
		return "", officeUnavailable("MagicDoc 富文本列表格式无效")
	}
	for _, item := range existing {
		if !strings.HasSuffix(item.Name, " ["+doc.ID+"]") && !strings.Contains(item.Name, " ["+doc.ID+":") {
			continue
		}
		if !strings.HasSuffix(item.Name, suffix) {
			return "", officeConflict("远端富文本的创建源快照不匹配，请核对并恢复迁移数据")
		}
	}
	for _, item := range existing {
		if !strings.HasSuffix(item.Name, suffix) {
			continue
		}
		if !validRichID(item.ID) {
			return "", officeUnavailable("MagicDoc 富文本文档 ID 无效")
		}
		return "rich:" + item.ID, nil
	}
	body, _ := json.Marshal(map[string]any{"name": name, "content": json.RawMessage(content), "icon": ""})
	raw, err = s.remote(ctx, "POST", "/studio/api/documents/", "application/json", bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	var out struct {
		ID string `json:"id"`
	}
	if json.Unmarshal(raw, &out) != nil || !validRichID(out.ID) {
		return "", officeUnavailable("MagicDoc 富文本创建失败")
	}
	return "rich:" + out.ID, nil
}
func validRichID(id string) bool { return len(id) == 32 && strings.Trim(id, "0123456789abcdef") == "" }

type RichRebindCommand struct {
	SourceSHA256 string `json:"source_sha256"`
	RemoteKey    string `json:"remote_key"`
}

// Rebinding is explicit, project-member-only and checks the latest remote file.
// Never restore the old Yjs snapshot over edits accepted after the DOCX migration.
func (s *ExternalDocumentService) RebindNativeRich(ctx context.Context, userID, loginID, documentID string, cmd RichRebindCommand) (ExternalSession, error) {
	var result ExternalSession
	if !s.Configured() {
		return result, officeUnavailable("独立文档服务尚未配置")
	}
	if !strings.HasPrefix(cmd.RemoteKey, "rich:") || !validRichID(strings.TrimPrefix(cmd.RemoteKey, "rich:")) {
		return result, invalid("富文本文档标识无效", nil)
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var doc store.Document
		if err := tx.First(&doc, "id = ?", documentID).Error; err != nil {
			return mapLookupError(err)
		}
		if err := requireProjectAccess(tx, doc.ProjectID, userID, true); err != nil {
			return mapLookupError(err)
		}
		if err := s.validateLogin(ctx, tx, userID, loginID); err != nil {
			return err
		}
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&doc, "id = ?", documentID).Error; err != nil {
			return err
		}
		if doc.DocumentType == nil || *doc.DocumentType != "document" || doc.OriginalObjectKey != "" {
			return invalid("仅支持原生文档修复，上传的 Word 文件保持原格式", nil)
		}
		var binding store.DocumentExternalBinding
		if err := tx.First(&binding, "document_id = ?", documentID).Error; err != nil {
			return mapLookupError(err)
		}
		if binding.ServiceURL != s.cfg.ExternalURL {
			return officeConflict("文档服务地址已变更")
		}
		if binding.RemoteKey == cmd.RemoteKey {
			result = s.externalURL(doc, binding.RemoteKey)
			return nil
		}
		if !strings.HasSuffix(binding.RemoteKey, ".docx") {
			return officeConflict("该文档没有待转换的 DOCX 绑定")
		}
		latest, _, err := s.ExternalDownload(ctx, userID, documentID)
		if err != nil {
			return err
		}
		if digest(latest) != cmd.SourceSHA256 {
			return officeConflict("源文档已有新修改，请重新读取并转换最新内容")
		}
		remote, err := s.remote(ctx, "GET", "/studio/api/documents/"+strings.TrimPrefix(cmd.RemoteKey, "rich:"), "", nil)
		if err != nil {
			return err
		}
		var target struct {
			Content json.RawMessage `json:"content"`
		}
		if json.Unmarshal(remote, &target) != nil {
			return officeUnavailable("MagicDoc 富文本响应无效")
		}
		if err := validateRichContent(target.Content); err != nil {
			return err
		}
		// Keep the exact pre-conversion source and target snapshot for recovery.
		backup := "documents/" + doc.ID + "/native-rich-migration/" + cmd.SourceSHA256 + ".docx"
		if err := s.storage.PutPrivate(ctx, backup, latest); err != nil {
			return internalError(err)
		}
		if err := s.storage.PutPrivate(ctx, backup+".rich.json", remote); err != nil {
			return internalError(err)
		}
		audit := store.DocumentExternalMigration{ID: uuid.NewString(), DocumentID: doc.ID, PreviousKey: binding.RemoteKey, CurrentKey: cmd.RemoteKey, SourceSHA256: cmd.SourceSHA256, BackupObjectKey: backup, CreatedAt: s.now()}
		if err := tx.Create(&audit).Error; err != nil {
			return err
		}
		if err := tx.Model(&binding).Updates(map[string]any{"remote_key": cmd.RemoteKey, "source_sha256": digest(target.Content)}).Error; err != nil {
			return err
		}
		if err := tx.Model(&doc).Updates(map[string]any{"file_type": "rich", "content_epoch": gorm.Expr("content_epoch + 1")}).Error; err != nil {
			return err
		}
		result = s.externalURL(doc, cmd.RemoteKey)
		return nil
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
