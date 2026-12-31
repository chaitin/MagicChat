package account

import (
	"context"
	"time"

	"app/internal/auth"
	"app/internal/store"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// Document browser credentials stay bound to their native login while the native
// access and refresh tokens rotate. Revoking the parent removes these sessions.
func (s *Service) CreateDocumentBrowserSession(ctx context.Context, parentID string) (SessionCredential, error) {
	var result SessionCredential
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var parent store.UserSession
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&parent, "id = ?", parentID).Error; err != nil {
			return unauthorized()
		}
		now := s.now().UTC()
		if parent.ParentSessionID != nil || !parent.ExpiresAt.After(now) {
			return unauthorized()
		}
		token, err := s.generateSessionToken()
		if err != nil {
			return internalError(err)
		}
		expiry := now.Add(24 * time.Hour)
		if parent.RefreshExpiresAt == nil && parent.ExpiresAt.Before(expiry) {
			expiry = parent.ExpiresAt
		}
		if parent.RefreshExpiresAt != nil && parent.RefreshExpiresAt.Before(expiry) {
			expiry = *parent.RefreshExpiresAt
		}
		row := store.UserSession{ID: uuid.NewString(), ParentSessionID: &parent.ID, UserID: parent.UserID, TokenHash: auth.HashSessionToken(token), ExpiresAt: expiry, CreatedAt: now, LastSeenAt: now, UserAgent: "document-workspace"}
		if err := tx.Create(&row).Error; err != nil {
			return internalError(err)
		}
		result = SessionCredential{Token: token, ExpiresAt: expiry}
		return nil
	})
	return result, err
}
