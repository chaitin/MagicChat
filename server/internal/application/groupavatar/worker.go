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
	"sync"
	"time"

	"app/internal/media"
	"app/internal/store"
	"gorm.io/gorm"
)

type Storage interface {
	ReadAvatar(context.Context, string) ([]byte, error)
	PutPublic(context.Context, string, io.Reader, int64, string) (string, error)
}

type Worker struct {
	db      *gorm.DB
	blobs   Storage
	mu      sync.Mutex
	pending map[string]bool
	wake    chan struct{}
}

func New(db *gorm.DB, blobs Storage) *Worker {
	return &Worker{db: db, blobs: blobs, pending: make(map[string]bool), wake: make(chan struct{}, 1)}
}

// Coalesce pending requests without blocking profile reads or realtime delivery.
func (w *Worker) Schedule(id string, membership bool) {
	w.mu.Lock()
	w.pending[id] = w.pending[id] || membership
	w.mu.Unlock()
	select {
	case w.wake <- struct{}{}:
	default:
	}
}

func (w *Worker) Run(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case <-w.wake:
		}
		w.mu.Lock()
		batch := w.pending
		w.pending = make(map[string]bool)
		w.mu.Unlock()
		for id, membership := range batch {
			if ctx.Err() != nil {
				return
			}
			job, cancel := context.WithTimeout(ctx, 30*time.Second)
			err := w.generate(job, id, membership, time.Now().UTC())
			cancel()
			if err != nil {
				w.db.Logger.Error(ctx, "generate group avatar %s: %v", id, err)
			}
		}
	}
}

func (w *Worker) generate(ctx context.Context, id string, membership bool, now time.Time) error {
	db := w.db.WithContext(ctx)
	eligible := func() *gorm.DB {
		q := db.Model(&store.Conversation{}).Where("id=? AND kind='group' AND status='active' AND avatar=''", id)
		if !membership {
			return q.Where("generated_avatar=''")
		}
		return q.Where("avatar_generated_at IS NULL OR avatar_generated_at <= ?", now.Add(-24*time.Hour))
	}
	var group store.Conversation
	result := eligible().Find(&group)
	if result.Error != nil || result.RowsAffected == 0 {
		return result.Error
	}
	var sources []string
	err := db.Table("conversation_members cm").
		Joins("LEFT JOIN users u ON cm.member_type='user' AND u.id=cm.member_id").
		Joins("LEFT JOIN apps a ON cm.member_type='app' AND a.id=cm.member_id").
		Where("cm.conversation_id=? AND cm.left_at IS NULL", id).
		Order("CASE cm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, cm.joined_at, cm.member_id").
		Limit(9).Pluck("COALESCE(u.avatar,a.avatar,'')", &sources).Error
	if err != nil || len(sources) == 0 {
		return err
	}
	parts := make([][]byte, len(sources))
	for i, source := range sources {
		parts[i], err = w.load(ctx, source)
		if err != nil {
			return err
		}
	}
	data, err := media.GroupAvatar(parts)
	if err != nil {
		return err
	}
	key := fmt.Sprintf("avatars/conversations/%s/generated/%x.webp", id, sha256.Sum256(data))
	if strings.HasSuffix(group.GeneratedAvatar, "/"+key) {
		return eligible().UpdateColumn("avatar_generated_at", now).Error
	}
	url, err := w.blobs.PutPublic(ctx, key, bytes.NewReader(data), int64(len(data)), "image/webp")
	if err != nil {
		return err
	}
	// Recheck after object I/O: a concurrent custom upload always wins.
	return eligible().Updates(map[string]any{"generated_avatar": url, "avatar_generated_at": now}).Error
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
	return nil, fmt.Errorf("missing builtin avatar %s", source)
}
