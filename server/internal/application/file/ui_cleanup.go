package file

import (
	"app/internal/store"
	"context"
	"time"
)

type temporaryDeleter interface {
	DeleteTemporary(context.Context, string) error
}

// Resources prepared by a failed send are never readable through an orphan
// marker. Reap old unbound uploads in bounded batches, including crash leftovers.
func (s *Service) ReapUIOrphans(ctx context.Context) error {
	deleter, ok := s.storage.(temporaryDeleter)
	if !ok || s.db == nil {
		return nil
	}
	var files []store.TemporaryFile
	if err := s.db.WithContext(ctx).Table("temporary_files f").Select("f.*").Joins("JOIN message_ui_assets a ON a.file_id=f.id").Where("a.created_at < ? AND NOT EXISTS (SELECT 1 FROM message_ui_attachments r WHERE r.file_id=f.id)", s.now().UTC().Add(-time.Hour)).Order("a.created_at ASC").Limit(100).Scan(&files).Error; err != nil {
		return err
	}
	for _, file := range files {
		if err := deleter.DeleteTemporary(ctx, file.ObjectKey); err != nil {
			return err
		}
		if err := s.db.WithContext(ctx).Where("id=? AND NOT EXISTS (SELECT 1 FROM message_ui_attachments r WHERE r.file_id=temporary_files.id)", file.ID).Delete(&store.TemporaryFile{}).Error; err != nil {
			return err
		}
	}
	return nil
}
func (s *Service) RunUICleanup(ctx context.Context) {
	ticker := time.NewTicker(15 * time.Minute)
	defer ticker.Stop()
	for {
		_ = s.ReapUIOrphans(ctx)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
