package sticker

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	fileapp "app/internal/application/file"
	"app/internal/media"
	"app/internal/store"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const (
	MaxItems = 300
	MaxBytes = 512 << 10
)

var (
	ErrInvalidID         = errors.New("表情 ID 无效")
	ErrNotFound          = errors.New("表情不存在")
	ErrFull              = errors.New("最多收藏 300 个表情")
	ErrInvalidName       = errors.New("表情名称须为 1 至 32 个字符且不能包含控制字符")
	ErrTooLarge          = errors.New("表情文件不能超过 512 KiB")
	ErrInvalidImage      = errors.New("请上传宽高均不超过 512px 的有效 WebP 表情")
	ErrAnimationTooLarge = fmt.Errorf("动图各帧累计像素不能超过 %d，请缩小图片尺寸或减少帧数", media.MaxStickerAnimationPixels)
)

// 下标也是已发送消息的永久编号；新增表情只能追加，不能重新排序。
var builtinNames = [...]string{
	"😀", "😘", "🥳", "😭", "🥺", "🤑", "🤒", "😴",
	"🥵", "😵", "🤐", "🫣", "😨", "🤬", "🔥", "💯",
	"🎉", "🏆", "🚀", "🤝", "🖕", "👌", "🫰", "🤙",
	"✌", "🤟", "👋", "🫶", "👏", "🫂", "💔", "🤡",
	"😂", "🤫", "🫪", "😜",
}

// 展示顺序独立于永久编号，调整面板布局时不改变历史消息和收藏指向的资源。
var builtinDisplayOrder = [...]int{
	// 脸部表情
	0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 31, 32, 33, 34, 35,
	// 手势
	19, 20, 21, 22, 23, 24, 25, 26, 27, 28,
	// 其他
	14, 15, 16, 17, 18, 29, 30,
}

type Sticker struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	URL          string `json:"url"`
	ThumbnailURL string `json:"thumbnail_url,omitempty"`
}

type List struct {
	BuiltinItems []Sticker `json:"builtin_items"`
	Items        []Sticker `json:"items"`
}

type ObjectStorage interface {
	PublicURL(context.Context, string) (string, error)
	ReadSticker(context.Context, string, int64) ([]byte, error)
	DeleteSticker(context.Context, string) error
}

type Service struct {
	db      *gorm.DB
	files   fileapp.PublicUploader
	objects ObjectStorage
}

func NewService(db *gorm.DB, files fileapp.PublicUploader, objects ObjectStorage) *Service {
	return &Service{db: db, files: files, objects: objects}
}

func builtinID(i int) string { return fmt.Sprintf("builtin:%04d", i) }

func builtin(i int) Sticker {
	return Sticker{ID: builtinID(i), Name: builtinNames[i], URL: fmt.Sprintf("/assets/stickers/builtin/%d.webp", i), ThumbnailURL: fmt.Sprintf("/assets/stickers/builtin/thumbnails/%d.webp", i)}
}

// 返回 -1 表示自定义资源。只允许一种规范拼写，避免同一表情占用多个收藏名额。
func parseID(id string) (int, error) {
	if strings.HasPrefix(id, "builtin:") {
		var n int
		if len(id) != len("builtin:0000") {
			return -1, ErrInvalidID
		}
		for _, c := range id[len("builtin:"):] {
			if c < '0' || c > '9' {
				return -1, ErrInvalidID
			}
			n = n*10 + int(c-'0')
		}
		if n >= len(builtinNames) {
			return -1, ErrNotFound
		}
		return n, nil
	}
	u, err := uuid.Parse(id)
	if err != nil || u.String() != id {
		return -1, ErrInvalidID
	}
	return -1, nil
}

func customRecord(db *gorm.DB, id string) (store.Sticker, error) {
	var row store.Sticker
	err := db.First(&row, "id = ?", id).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return row, ErrNotFound
	}
	return row, err
}

// 发送消息只需要表情名称，不应依赖对象存储是否在线。
func (s *Service) Name(ctx context.Context, id string) (string, error) {
	i, err := parseID(id)
	if err != nil {
		return "", err
	}
	if i >= 0 {
		return builtinNames[i], nil
	}
	row, err := customRecord(s.db.WithContext(ctx), id)
	return row.Name, err
}

func ValidateID(id string) error {
	_, err := parseID(id)
	return err
}

func (s *Service) custom(ctx context.Context, row store.Sticker) (Sticker, error) {
	if s.objects == nil {
		return Sticker{}, errors.New("表情存储未配置")
	}
	url, err := s.objects.PublicURL(ctx, row.ObjectKey)
	if err != nil {
		return Sticker{}, err
	}
	item := Sticker{ID: row.ID, Name: row.Name, URL: url}
	if row.ThumbnailObjectKey != nil {
		if *row.ThumbnailObjectKey == row.ObjectKey {
			item.ThumbnailURL = url
		} else {
			item.ThumbnailURL, err = s.objects.PublicURL(ctx, *row.ThumbnailObjectKey)
			if err != nil {
				return Sticker{}, err
			}
		}
	}
	return item, nil
}

func (s *Service) Get(ctx context.Context, id string) (Sticker, error) {
	i, err := parseID(id)
	if err != nil {
		return Sticker{}, err
	}
	if i >= 0 {
		return builtin(i), nil
	}
	row, err := customRecord(s.db.WithContext(ctx), id)
	if err != nil {
		return Sticker{}, err
	}
	return s.custom(ctx, row)
}

func (s *Service) List(ctx context.Context, userID string) (List, error) {
	db := s.db.WithContext(ctx)
	var refs []store.UserSticker
	if err := db.Where("user_id = ?", userID).Order("created_at DESC, sticker_id").Find(&refs).Error; err != nil {
		return List{}, err
	}
	result := List{BuiltinItems: make([]Sticker, len(builtinDisplayOrder)), Items: make([]Sticker, len(refs))}
	for pos, id := range builtinDisplayOrder {
		result.BuiltinItems[pos] = builtin(id)
	}
	// UUID 和内置 ID 共用一个收藏列表，批量加载自定义资源，避免按行查询。
	custom := make(map[string]int)
	ids := make([]string, 0, len(refs))
	for j, ref := range refs {
		i, err := parseID(ref.StickerID)
		if err != nil {
			return List{}, err
		}
		if i >= 0 {
			result.Items[j] = builtin(i)
			continue
		}
		custom[ref.StickerID] = j
		ids = append(ids, ref.StickerID)
	}
	if len(ids) > 0 {
		var rows []store.Sticker
		if err := db.Where("id IN ?", ids).Find(&rows).Error; err != nil {
			return List{}, err
		}
		if len(rows) != len(ids) {
			return List{}, ErrNotFound
		}
		for _, row := range rows {
			item, err := s.custom(ctx, row)
			if err != nil {
				return List{}, err
			}
			result.Items[custom[row.ID]] = item
		}
	}
	return result, nil
}

func (s *Service) Add(ctx context.Context, userID, id string) (Sticker, error) {
	item, err := s.Get(ctx, id)
	if err != nil {
		return Sticker{}, err
	}
	return item, s.save(ctx, userID, id, nil)
}

func (s *Service) Remove(ctx context.Context, userID, id string) error {
	if _, err := parseID(id); err != nil {
		return err
	}
	return s.db.WithContext(ctx).Where("user_id = ? AND sticker_id = ?", userID, id).Delete(&store.UserSticker{}).Error
}

func checkLimit(db *gorm.DB, userID string) error {
	var count int64
	if err := db.Model(&store.UserSticker{}).Where("user_id = ?", userID).Count(&count).Error; err != nil {
		return err
	}
	if count >= MaxItems {
		return ErrFull
	}
	return nil
}

func lockCollector(tx *gorm.DB, userID string) error {
	return tx.Clauses(clause.Locking{Strength: "UPDATE"}).Select("id").First(&store.User{}, "id = ?", userID).Error
}

func (s *Service) save(ctx context.Context, userID, id string, fresh *store.Sticker) error {
	commitAttempted := false
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		// 同一账号跨设备添加时，串行检查重复收藏及数量上限。
		if err := lockCollector(tx, userID); err != nil {
			return err
		}
		if fresh == nil {
			var count int64
			if err := tx.Model(&store.UserSticker{}).Where("user_id = ? AND sticker_id = ?", userID, id).Count(&count).Error; err != nil {
				return err
			}
			if count > 0 {
				return nil
			}
		}
		if err := checkLimit(tx, userID); err != nil {
			return err
		}
		if fresh != nil {
			if err := tx.Create(fresh).Error; err != nil {
				return err
			}
		}
		if err := tx.Create(&store.UserSticker{UserID: userID, StickerID: id}).Error; err != nil {
			return err
		}
		commitAttempted = true
		return nil
	})
	if err != nil && fresh != nil {
		s.discardUpload(ctx, userID, fresh, commitAttempted)
	}
	return err
}

func (s *Service) discardUpload(ctx context.Context, userID string, fresh *store.Sticker, commitAttempted bool) {
	cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if commitAttempted {
		// COMMIT 回执丢失不等于回滚。重新拿到同一把用户行锁后，再确认资源不存在。
		var count int64
		err := s.db.WithContext(cleanup).Transaction(func(tx *gorm.DB) error {
			if err := lockCollector(tx, userID); err != nil {
				return err
			}
			return tx.Model(&store.Sticker{}).Where("object_key = ?", fresh.ObjectKey).Count(&count).Error
		})
		if err != nil {
			slog.Error("无法确认表情是否入库，保留文件", "sticker_id", fresh.ID, "error", err)
			return
		}
		if count != 0 {
			return
		}
	}
	keys := []string{fresh.ObjectKey}
	if fresh.ThumbnailObjectKey != nil && *fresh.ThumbnailObjectKey != fresh.ObjectKey {
		keys = append(keys, *fresh.ThumbnailObjectKey)
	}
	for _, key := range keys {
		if err := s.objects.DeleteSticker(cleanup, key); err != nil {
			slog.Error("清理未入库的表情文件失败", "sticker_id", fresh.ID, "key", key, "error", err)
		}
	}
}

func (s *Service) put(ctx context.Context, key string, data []byte) (fileapp.PublicFile, error) {
	return s.files.UploadPublic(ctx, fileapp.UploadPublicCommand{ObjectKey: key, Content: bytes.NewReader(data), ContentType: "image/webp", SizeBytes: int64(len(data))})
}

func (s *Service) putThumbnail(ctx context.Context, row *store.Sticker, thumb []byte) (string, error) {
	if len(thumb) == 0 {
		row.ThumbnailObjectKey = &row.ObjectKey
		return s.objects.PublicURL(ctx, row.ObjectKey)
	}
	key := "stickers/thumbnails/" + row.ID + ".webp"
	row.ThumbnailObjectKey = &key
	file, err := s.put(ctx, key, thumb)
	return file.URL, err
}

func (s *Service) Upload(ctx context.Context, userID, name string, data []byte) (Sticker, error) {
	name = strings.TrimSpace(name)
	if name == "" || !utf8.ValidString(name) || utf8.RuneCountInString(name) > 32 || strings.IndexFunc(name, unicode.IsControl) >= 0 {
		return Sticker{}, ErrInvalidName
	}
	if len(data) > MaxBytes {
		return Sticker{}, ErrTooLarge
	}
	if err := checkLimit(s.db.WithContext(ctx), userID); err != nil {
		return Sticker{}, err
	}
	thumb, err := media.StickerThumbnail(data)
	if err != nil {
		if errors.Is(err, media.ErrImageWebPEncoding) {
			return Sticker{}, err
		}
		if errors.Is(err, media.ErrStickerAnimationTooLarge) {
			return Sticker{}, ErrAnimationTooLarge
		}
		return Sticker{}, ErrInvalidImage
	}
	if s.files == nil || s.objects == nil {
		return Sticker{}, errors.New("表情存储未配置")
	}
	id := uuid.NewString()
	key := "stickers/" + id + ".webp"
	file, err := s.put(ctx, key, data)
	if err != nil {
		return Sticker{}, err
	}
	row := store.Sticker{ID: id, Name: name, ObjectKey: key}
	thumbnailURL, err := s.putThumbnail(ctx, &row, thumb)
	if err != nil {
		s.discardUpload(ctx, userID, &row, false)
		return Sticker{}, err
	}
	if err := s.save(ctx, userID, id, &row); err != nil {
		return Sticker{}, err
	}
	return Sticker{ID: id, Name: name, URL: file.URL, ThumbnailURL: thumbnailURL}, nil
}
