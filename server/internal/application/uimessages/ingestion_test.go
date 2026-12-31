package uimessages

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"app/internal/config"
	"app/internal/store"
	"app/internal/uimessage"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func TestMinimumBurstAdmitsMaximumSupportedMessage(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer sqlDB.Close()
	if err := db.AutoMigrate(&store.UIIngestBucket{}, &store.UIIngestLease{}); err != nil {
		t.Fatal(err)
	}
	body := uimessage.Body{Type: "ui"}
	for range 3 {
		body.Blocks = append(body.Blocks, uimessage.Block{Type: "image", URL: "https://example.com/image", Alt: "image"})
	}
	for range 5 {
		body.Blocks = append(body.Blocks, uimessage.Block{Type: "link", Title: "link", URL: "https://example.com", Icon: "https://example.com/icon"})
	}
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	body, err = uimessage.ParseSend(raw)
	if err != nil {
		t.Fatalf("maximum resource count is a supported message: %v", err)
	}
	cfg := config.DefaultUIMessagesConfig()
	cfg.AppBytesBurst, cfg.GlobalBytesBurst = 17039360, 17039360
	svc := NewService(Dependencies{DB: db, Config: cfg})
	release, err := svc.AcquireIngestion(context.Background(), "app", body)
	if err != nil {
		t.Fatalf("minimum capacity must admit a maximum reservation: %v", err)
	}
	defer release()
	var buckets []store.UIIngestBucket
	if err := db.Find(&buckets).Error; err != nil || len(buckets) != 2 {
		t.Fatalf("buckets: %v %v", buckets, err)
	}
	for _, bucket := range buckets {
		if bucket.Bytes != 0 {
			t.Fatalf("expected the complete reservation, got %v remaining bytes", bucket.Bytes)
		}
	}
}

func TestAdmissionAndFailedAttemptBudgetDoNotDependOnHTTP(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer sqlDB.Close()
	if err := db.AutoMigrate(&store.UIIngestBucket{}, &store.UIIngestLease{}); err != nil {
		t.Fatal(err)
	}
	cfg := config.DefaultUIMessagesConfig()
	cfg.RequestBurst = 1
	one, two := NewService(Dependencies{DB: db, Config: cfg}), NewService(Dependencies{DB: db, Config: cfg})
	body := uimessage.Body{Type: "ui", Blocks: []uimessage.Block{{Type: "image", URL: "https://example.com/image", Alt: "image"}}}
	release, err := one.AcquireIngestion(context.Background(), "app", body)
	if err != nil {
		t.Fatal(err)
	}
	release()
	_, err = two.AcquireIngestion(context.Background(), "app", body)
	var limited Error
	if !errors.As(err, &limited) || limited.Code != "rate_limited" || limited.RetryAfterSeconds < 1 {
		t.Fatalf("failure budget not shared: %v", err)
	}
	var count int64
	if err := db.Model(&store.UIIngestLease{}).Count(&count).Error; err != nil || count != 0 {
		t.Fatalf("lease leak: %d %v", count, err)
	}
}
