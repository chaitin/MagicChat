package groupavatar

import (
	"bytes"
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"app/internal/media"
	"app/internal/store"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type Storage interface {
	PruneGenerated(context.Context, string, string, string, time.Time) error
	ReadAvatar(context.Context, string) ([]byte, error)
	PutPublic(context.Context, string, io.Reader, int64, string) (string, error)
}

type Worker struct {
	db    *gorm.DB
	blobs Storage
}

func New(db *gorm.DB, blobs Storage) *Worker { return &Worker{db: db, blobs: blobs} }

func (w *Worker) Run(ctx context.Context) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for ctx.Err() == nil {
		job, cancel := context.WithTimeout(ctx, 30*time.Second)
		found, err := w.process(job, time.Now().UTC())
		cancel()
		if err != nil {
			w.db.Logger.Error(ctx, "process group avatar: %v", err)
		}
		if found && err == nil {
			continue
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// 租约同时用作写回凭证。成员变化会重排时间，旧任务不能清掉新任务。
func (w *Worker) process(ctx context.Context, now time.Time) (bool, error) {
	db := w.db.WithContext(ctx)
	var group store.Conversation
	lease := now.Add(time.Minute).Truncate(time.Microsecond)
	err := db.Transaction(func(tx *gorm.DB) error {
		result := tx.Select("id", "generated_avatar").Clauses(clause.Locking{Strength: "UPDATE", Options: "SKIP LOCKED"}).Where("avatar_next_generate_at <= ? AND kind='group' AND status='active' AND avatar=''", now).Order("avatar_next_generate_at,id").Limit(1).Find(&group)
		if result.Error != nil || result.RowsAffected == 0 {
			return result.Error
		}
		return tx.Exec("UPDATE conversations SET avatar_next_generate_at=? WHERE id=?", lease, group.ID).Error
	})
	if err != nil || group.ID == "" {
		return false, err
	}
	eligible := func() *gorm.DB {
		return db.Model(&store.Conversation{}).Where("id=? AND avatar_next_generate_at=? AND status='active' AND avatar=''", group.ID, lease)
	}
	if err := w.generate(ctx, group, now, eligible); err != nil {
		// 超时或进程退出时租约自然到期；正常失败退避五分钟。
		if ctx.Err() == nil {
			if retryErr := eligible().UpdateColumn("avatar_next_generate_at", now.Add(5*time.Minute)).Error; retryErr != nil {
				return true, retryErr
			}
		}
		return true, fmt.Errorf("group %s: %w", group.ID, err)
	}
	return true, nil
}

func (w *Worker) generate(ctx context.Context, group store.Conversation, now time.Time, eligible func() *gorm.DB) error {
	db := w.db.WithContext(ctx)
	id := group.ID
	var sources []string
	err := db.Table("conversation_members cm").
		Joins("LEFT JOIN users u ON cm.member_type='user' AND u.id=cm.member_id").
		Joins("LEFT JOIN apps a ON cm.member_type='app' AND a.id=cm.member_id").
		Where("cm.conversation_id=? AND cm.left_at IS NULL", id).
		Order("CASE cm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, cm.joined_at, cm.member_id").
		Limit(9).Pluck("COALESCE(u.avatar,a.avatar,'')", &sources).Error
	if err != nil {
		return err
	}
	if len(sources) == 0 {
		return eligible().UpdateColumn("avatar_next_generate_at", nil).Error
	}
	parts := make([][]byte, len(sources))
	for i, source := range sources {
		parts[i], err = w.load(ctx, source)
		if err != nil {
			return err
		}
	}
	data, err := media.GroupAvatar(parts, func() ([]byte, error) { return w.load(ctx, store.DefaultUserAvatar) })
	if err != nil {
		return err
	}
	key := fmt.Sprintf("avatars/conversations/%s/generated/%x.webp", id, sha256.Sum256(data))
	updates := map[string]any{"avatar_generated_at": now, "avatar_next_generate_at": nil}
	if strings.HasSuffix(group.GeneratedAvatar, "/"+key) {
		return eligible().UpdateColumns(updates).Error
	}
	url, err := w.blobs.PutPublic(ctx, key, bytes.NewReader(data), int64(len(data)), "image/webp")
	if err != nil {
		return err
	}
	updates["generated_avatar"] = url
	result := eligible().Updates(updates)
	if result.Error == nil && result.RowsAffected > 0 && group.GeneratedAvatar != "" {
		if err := w.blobs.PruneGenerated(ctx, id, url, group.GeneratedAvatar, now.Add(-7*24*time.Hour)); err != nil {
			db.Logger.Error(ctx, "prune generated avatars for %s: %v", id, err)
		}
	}
	return result.Error
}

var builtin = regexp.MustCompile("^/assets/avatars/builtin/[0-9]{2}[.]webp$")

func (w *Worker) load(ctx context.Context, source string) ([]byte, error) {
	if !builtin.MatchString(source) {
		if source != "" {
			b, err := w.blobs.ReadAvatar(ctx, source)
			if err != nil || len(b) > 0 {
				return b, err
			}
		}
		source = store.DefaultUserAvatar
	}
	for _, root := range []string{".", "../client/admin/public", "client/admin/public"} {
		b, err := os.ReadFile(filepath.Join(root, source))
		if err == nil {
			return b, nil
		}
	}
	if source != store.DefaultUserAvatar {
		return w.load(ctx, store.DefaultUserAvatar)
	}
	return nil, fmt.Errorf("missing builtin avatar %s", source)
}
