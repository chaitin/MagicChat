package sticker

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"io"
	"os"
	"path/filepath"
	"testing"

	fileapp "app/internal/application/file"
	"app/internal/media"
	"app/internal/store"

	"github.com/chai2010/webp"
	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

func TestBuiltinStickerFiles(t *testing.T) {
	// 服务端单独部署时没有客户端源码；在完整工作区内检查编号与 Web 发布目录一致。
	dir := "../../../../client/web/public"
	if _, err := os.Stat(dir); os.IsNotExist(err) {
		t.Skip("缺少 Web 静态资源目录")
	}
	for i, name := range builtinNames {
		data, err := os.ReadFile(filepath.Join(dir, "assets/stickers/builtin", fmt.Sprintf("%d.webp", i)))
		if err != nil {
			t.Fatal(err)
		}
		// MaxBytes 只限制用户上传，内置原图只校验 WebP 内容和尺寸。
		if name == "" || media.ValidateStickerWebP(data) != nil {
			t.Errorf("内置表情 %s %s 不符合规范", builtinID(i), name)
		}
		thumb, err := os.ReadFile(filepath.Join(dir, builtin(i).ThumbnailURL))
		if err != nil {
			t.Fatal(err)
		}
		if edge, err := media.StickerThumbnail(thumb); err != nil || edge != nil {
			t.Fatalf("%s 缩略图不是合规小静图：%v", name, err)
		}
	}
}

func stickerTestDB(t *testing.T) (*gorm.DB, string) {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&store.User{}, &store.Sticker{}, &store.UserSticker{}); err != nil {
		t.Fatal(err)
	}
	userID := uuid.NewString()
	if err := db.Create(&store.User{ID: userID, Email: "stickers@example.test", Name: "收藏测试"}).Error; err != nil {
		t.Fatal(err)
	}
	return db, userID
}

func TestFullCollectionStillAllowsDuplicateAndRemoval(t *testing.T) {
	db, userID := stickerTestDB(t)
	rows := make([]store.UserSticker, MaxItems-1)
	for i := range rows {
		rows[i] = store.UserSticker{UserID: userID, StickerID: uuid.NewString()}
	}
	if err := db.Create(&rows).Error; err != nil {
		t.Fatal(err)
	}
	service := NewService(db, nil, nil)
	ctx := t.Context()
	for range 2 {
		if _, err := service.Add(ctx, userID, "builtin:0000"); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := service.Add(ctx, userID, "builtin:0001"); err != ErrFull {
		t.Fatalf("满额后新增：%v", err)
	}
	if err := service.Remove(ctx, userID, "builtin:0000"); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Add(ctx, userID, "builtin:0001"); err != nil {
		t.Fatal(err)
	}
}

type cleanupRecorder struct {
	ObjectStorage
	deleted []string
}

func (r *cleanupRecorder) DeleteSticker(ctx context.Context, key string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	r.deleted = append(r.deleted, key)
	return nil
}

func TestStickerUploadCompensation(t *testing.T) {
	db, userID := stickerTestDB(t)
	objects := &cleanupRecorder{}
	service := NewService(db, nil, objects)
	fresh := store.Sticker{ID: uuid.NewString(), Name: "收到", ObjectKey: "stickers/new.webp"}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := service.save(ctx, userID, fresh.ID, &fresh); err == nil || len(objects.deleted) != 1 {
		t.Fatalf("请求取消后仍应清理新文件：%v %v", err, objects.deleted)
	}
	if err := db.Create(&fresh).Error; err != nil {
		t.Fatal(err)
	}
	service.discardUpload(ctx, userID, &fresh, true)
	if len(objects.deleted) != 1 {
		t.Fatal("提交回执丢失时不能删除已入库的表情")
	}
	other := store.Sticker{ID: uuid.NewString(), ObjectKey: "stickers/other.webp"}
	service.discardUpload(ctx, userID, &other, true)
	if len(objects.deleted) != 2 || objects.deleted[1] != other.ObjectKey {
		t.Fatalf("确认未入库后应清理对应文件：%v", objects.deleted)
	}
}

type thumbnailStore struct {
	ObjectStorage
	files map[string][]byte
	reads int
}

func (s *thumbnailStore) ReadSticker(_ context.Context, key string, _ int64) ([]byte, error) {
	s.reads++
	return s.files[key], nil
}
func (s *thumbnailStore) PublicURL(_ context.Context, key string) (string, error) {
	return "/" + key, nil
}
func (s *thumbnailStore) UploadPublic(_ context.Context, cmd fileapp.UploadPublicCommand) (fileapp.PublicFile, error) {
	b, err := io.ReadAll(cmd.Content)
	s.files[cmd.ObjectKey] = b
	return fileapp.PublicFile{URL: "/" + cmd.ObjectKey}, err
}

func TestBackfillAndReuseSmallSticker(t *testing.T) {
	db, userID := stickerTestDB(t)
	storeFiles := &thumbnailStore{files: map[string][]byte{}}
	s := NewService(db, storeFiles, storeFiles)
	var small bytes.Buffer
	if err := webp.Encode(&small, image.NewRGBA(image.Rect(0, 0, 80, 90)), nil); err != nil {
		t.Fatal(err)
	}
	item, err := s.Upload(t.Context(), userID, "小图", small.Bytes())
	if err != nil || item.ThumbnailURL != item.URL || len(storeFiles.files) != 1 {
		t.Fatalf("小图未复用: %+v %v", item, err)
	}
	old := store.Sticker{ID: uuid.NewString(), Name: "旧图", ObjectKey: "stickers/old.webp"}
	if err = db.Create(&old).Error; err != nil {
		t.Fatal(err)
	}
	var large bytes.Buffer
	if err = webp.Encode(&large, image.NewRGBA(image.Rect(0, 0, 400, 200)), nil); err != nil {
		t.Fatal(err)
	}
	storeFiles.files[old.ObjectKey] = large.Bytes()
	s.BackfillThumbnails(t.Context())
	s.BackfillThumbnails(t.Context())
	got, err := s.Get(t.Context(), old.ID)
	key := "stickers/thumbnails/" + old.ID + ".webp"
	if err != nil || got.ThumbnailURL != "/"+key || storeFiles.reads != 1 {
		t.Fatalf("历史回填异常：%+v %v %d", got, err, storeFiles.reads)
	}
	w, h, err := media.WebPDimensions(storeFiles.files[key])
	if err != nil || w != 128 || h != 64 {
		t.Fatalf("缩略图尺寸 %dx%d %v", w, h, err)
	}
}
