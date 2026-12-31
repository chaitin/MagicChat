package document

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"time"

	"app/internal/config"
	"app/internal/store"
	"gorm.io/gorm"
)

// These values identify persisted historical sources for explicit migration.
const EngineYjs = "yjs"
const EngineMagicDoc = "magicdoc"
const EngineExternal = "external"

type DocumentStorage interface {
	PutPrivate(context.Context, string, []byte) error
	GetPrivate(context.Context, string) (io.ReadCloser, error)
}
type ExternalDocumentService struct {
	db      *gorm.DB
	cfg     config.MagicDocConfig
	storage DocumentStorage
	http    *http.Client
	now     func() time.Time
}

func NewExternalDocumentService(db *gorm.DB, cfg config.MagicDocConfig, storage DocumentStorage) *ExternalDocumentService {
	if cfg.MaxDocumentBytes <= 0 {
		cfg.MaxDocumentBytes = 50 << 20
	}
	return &ExternalDocumentService{db: db, cfg: cfg, storage: storage, http: &http.Client{Timeout: 30 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}, now: func() time.Time { return time.Now().UTC() }}
}
func (s *ExternalDocumentService) Configured() bool {
	return s != nil && s.cfg.Enabled && s.cfg.ExternalURL != ""
}
func officeUnavailable(message string) error                { return newError(CodeServiceUnavailable, message, nil) }
func officeConflict(message string) error                   { return newError(CodeConflict, message, nil) }
func digest(data []byte) string                             { sum := sha256.Sum256(data); return hex.EncodeToString(sum[:]) }
func (s *ExternalDocumentService) marshal(value any) []byte { b, _ := json.Marshal(value); return b }
func (s *ExternalDocumentService) validateLogin(ctx context.Context, tx *gorm.DB, userID, sessionID string) error {
	var count int64
	err := tx.WithContext(ctx).Table("user_sessions us").Joins("JOIN users u ON u.id = us.user_id").Where("us.id = ? AND us.user_id = ? AND us.expires_at > ? AND u.status = ?", sessionID, userID, s.now(), store.UserStatusActive).Count(&count).Error
	if err != nil {
		return internalError(err)
	}
	if count != 1 {
		return notFound(nil)
	}
	return nil
}

func (s *ExternalDocumentService) readBlob(ctx context.Context, key string) ([]byte, error) {
	r, err := s.storage.GetPrivate(ctx, key)
	if err != nil {
		return nil, internalError(err)
	}
	defer r.Close()
	data, err := io.ReadAll(io.LimitReader(r, s.cfg.MaxDocumentBytes+1))
	if err != nil {
		return nil, internalError(err)
	}
	if int64(len(data)) > s.cfg.MaxDocumentBytes {
		return nil, invalid("文档超过大小限制", nil)
	}
	return data, nil
}
