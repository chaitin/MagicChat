package sticker

import (
	"context"
	"log/slog"
	"time"

	"app/internal/media"
	"app/internal/store"
)

// 启动时按主键顺序扫描一次。原图不可变，多个实例生成同一个对象键也不影响历史消息。
func (s *Service) BackfillThumbnails(ctx context.Context) {
	const batch = 32
	var after string
	for ctx.Err() == nil {
		var rows []store.Sticker
		query := s.db.WithContext(ctx).Where("thumbnail_object_key IS NULL").Order("id").Limit(batch)
		if after != "" {
			query = query.Where("id > ?", after)
		}
		if err := query.Find(&rows).Error; err != nil {
			if ctx.Err() == nil {
				slog.Error("读取待补齐的表情失败", "error", err)
			}
			return
		}
		for _, row := range rows {
			if ctx.Err() != nil {
				return
			}
			after = row.ID
			if err := s.backfillOne(ctx, row); err != nil && ctx.Err() == nil {
				slog.Warn("补齐表情缩略图失败，下次启动重试", "sticker_id", row.ID, "error", err)
			}
		}
		if len(rows) < batch {
			return
		}
	}
}

func (s *Service) backfillOne(parent context.Context, row store.Sticker) error {
	ctx, cancel := context.WithTimeout(parent, 30*time.Second)
	defer cancel()
	data, err := s.objects.ReadSticker(ctx, row.ObjectKey, MaxBytes)
	if err != nil {
		return err
	}
	thumb, err := media.StickerThumbnail(data)
	if err != nil {
		return err
	}
	if _, err = s.putThumbnail(ctx, &row, thumb); err != nil {
		return err
	}
	// 回填固定键，提交结果未知时不可删除其他实例也可能已发布的静态图。
	return s.db.WithContext(ctx).Model(&store.Sticker{}).Where("id = ? AND object_key = ? AND thumbnail_object_key IS NULL", row.ID, row.ObjectKey).Update("thumbnail_object_key", *row.ThumbnailObjectKey).Error
}
