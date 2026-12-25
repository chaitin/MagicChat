package sticker

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"app/internal/media"
	"app/internal/store"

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
		if name == "" || len(data) > MaxBytes || media.ValidateStickerWebP(data) != nil {
			t.Errorf("内置表情 %s %s 不符合规范", builtinID(i), name)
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
	service := NewService(db, "", nil, nil)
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
	service := NewService(db, "", nil, objects)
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
