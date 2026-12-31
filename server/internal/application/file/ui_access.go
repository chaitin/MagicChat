package file

import (
	"context"
	"errors"
	"time"

	"app/internal/store"

	"gorm.io/gorm"
)

func deniedUIFile() error { return newError(CodeNotFound, "附件不存在或无权访问", nil) }

// Unscoped signing cannot issue a URL for a protected UI asset. User/app reads
// must supply immutable actor identity and pass the same application policy.
func (s *Service) authorizeUIFiles(ctx context.Context, ids []string, userID, appID, messageID string) error {
	var assets []store.MessageUIAsset
	if err := s.db.WithContext(ctx).Where("file_id IN ?", ids).Find(&assets).Error; err != nil {
		return err
	}
	for _, asset := range assets {
		if s.messageAccess == nil || (userID == "" && appID == "") {
			return deniedUIFile()
		}
		var refs []store.MessageUIAttachment
		query := s.db.WithContext(ctx).Where("file_id=?", asset.FileID)
		if appID != "" {
			query = query.Where("message_id=?", messageID)
		}
		if err := query.Find(&refs).Error; err != nil {
			return err
		}
		allowed := false
		for _, ref := range refs {
			message, err := s.loadUIAttachmentMessage(ctx, ref.MessageID)
			if errors.Is(err, gorm.ErrRecordNotFound) {
				continue
			}
			if err != nil {
				return err
			}
			var access bool
			if userID != "" {
				access, err = s.messageAccess.CanReadMessageAttachment(ctx, userID, message.ConversationID, message.Seq)
			} else {
				access, err = s.messageAccess.CanReadAppMessageAttachment(ctx, appID, message.ConversationID, message.Seq)
			}
			if err != nil {
				return err
			}
			if access {
				allowed = true
				break
			}
		}
		if !allowed {
			return deniedUIFile()
		}
	}
	return nil
}

func (s *Service) ResolveTemporaryURLsForUser(ctx context.Context, userID string, rawIDs []string) ([]ResolvedTemporaryURL, error) {
	if userID == "" {
		return nil, deniedUIFile()
	}
	ids, err := normalizeTemporaryFileIDs(rawIDs)
	if err != nil {
		return nil, err
	}
	if err := s.authorizeUIFiles(ctx, ids, userID, "", ""); err != nil {
		return nil, err
	}
	return s.resolveTemporaryURLs(ctx, ids)
}

func (s *Service) ResolveTemporaryURLsForApp(ctx context.Context, appID, messageID string, rawIDs []string) ([]ResolvedTemporaryURL, error) {
	if appID == "" {
		return nil, deniedUIFile()
	}
	ids, err := normalizeTemporaryFileIDs(rawIDs)
	if err != nil {
		return nil, err
	}
	if err := s.authorizeUIFiles(ctx, ids, "", appID, messageID); err != nil {
		return nil, err
	}
	return s.resolveTemporaryURLs(ctx, ids)
}

func (s *Service) ContainsUIAssets(ids []string) bool {
	var count int64
	return s.db.Model(&store.MessageUIAsset{}).Where("file_id IN ?", ids).Count(&count).Error != nil || count > 0
}

func (s *Service) loadUIAttachmentMessage(ctx context.Context, messageID string) (store.Message, error) {
	db := s.db.WithContext(ctx)
	if store.MessagePartitioningEnabled(db) {
		var registry store.MessageRegistry
		if err := applyOnlineStoredMessageWindowForUI(db).Where("id=? AND revoked_at IS NULL AND deleted_at IS NULL", messageID).First(&registry).Error; err != nil {
			return store.Message{}, err
		}
		message, err := store.LoadMessageByRegistry(ctx, db, registry)
		if err == nil && (message.RevokedAt != nil || message.DeletedAt != nil) {
			err = gorm.ErrRecordNotFound
		}
		return message, err
	}
	var message store.Message
	err := applyOnlineStoredMessageWindowForUI(db).Where("id=? AND revoked_at IS NULL AND deleted_at IS NULL", messageID).First(&message).Error
	return message, err
}

func applyOnlineStoredMessageWindowForUI(db *gorm.DB) *gorm.DB {
	now := time.Now().UTC()
	if store.MessagePartitioningEnabled(db) {
		return db.Where("partition_year>=? AND partition_year<=?", store.MessageMinimumOnlineYear(now), store.MessageMaximumOnlineYear(now))
	}
	return db.Where("created_at>=? AND created_at<?", store.MessageOnlineCutoff(now), store.MessageOnlineEnd(now))
}
