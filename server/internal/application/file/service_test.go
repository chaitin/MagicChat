package file

import (
	"bytes"
	"context"
	"io"
	"strings"
	"testing"
	"time"

	"app/internal/store"

	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

func TestServiceUploadsTemporaryFileAndResolvesURL(t *testing.T) {
	db := openFileTestDB(t)
	now := time.Date(2026, 7, 15, 6, 30, 0, 0, time.UTC)
	fileID := uuid.NewString()
	storage := &recordingBlobStorage{presignNow: now}
	service := NewService(Dependencies{
		DB:                  db,
		Storage:             storage,
		Now:                 func() time.Time { return now },
		NewID:               func() string { return fileID },
		TemporaryExpireDays: 180,
	})

	value, err := service.UploadTemporary(context.Background(), UploadTemporaryCommand{
		Content:     strings.NewReader("temporary content"),
		ContentType: "text/plain",
		SizeBytes:   int64(len("temporary content")),
	})
	if err != nil {
		t.Fatalf("upload temporary file: %v", err)
	}
	if value.ID != fileID || value.CreatedAt != now || !strings.HasPrefix(value.ObjectKey, TemporaryStandardObjectPrefix+"2026/07/15/") {
		t.Fatalf("temporary file = %#v", value)
	}
	wantExpiresAt := now.AddDate(0, 0, DefaultTemporaryExpireDays)
	if !value.ExpiresAt.Equal(wantExpiresAt) {
		t.Fatalf("temporary file expires at = %v, want %v", value.ExpiresAt, wantExpiresAt)
	}
	if string(storage.temporaryContent) != "temporary content" || storage.temporaryContentType != "text/plain" {
		t.Fatalf("temporary upload = %q, type = %q", storage.temporaryContent, storage.temporaryContentType)
	}
	if storage.temporaryKey != value.ObjectKey {
		t.Fatalf("temporary upload key = %q, want %q", storage.temporaryKey, value.ObjectKey)
	}

	var stored store.TemporaryFile
	if err := db.First(&stored, "id = ?", fileID).Error; err != nil {
		t.Fatalf("load stored temporary file: %v", err)
	}
	if stored.ObjectKey != value.ObjectKey || stored.SizeBytes != value.SizeBytes || !stored.ExpiresAt.Equal(wantExpiresAt) {
		t.Fatalf("stored temporary file = %#v", stored)
	}

	resolved, err := service.ResolveTemporaryURL(context.Background(), fileID)
	if err != nil {
		t.Fatalf("resolve temporary URL: %v", err)
	}
	if resolved.FileID != fileID || resolved.SizeBytes != value.SizeBytes || resolved.URL != "https://assets.example.test/temporary/"+value.ObjectKey {
		t.Fatalf("resolved URL = %#v", resolved)
	}
	if storage.presignTTL != 24*time.Hour {
		t.Fatalf("presign TTL = %v, want %v", storage.presignTTL, 24*time.Hour)
	}
	if !resolved.ExpiresAt.Equal(now.Add(24 * time.Hour)) {
		t.Fatalf("resolved URL expires at = %v", resolved.ExpiresAt)
	}
}

func TestServiceClassifiesTemporaryFilesBySizeAndRejectsOversize(t *testing.T) {
	now := time.Date(2026, 7, 15, 6, 30, 0, 0, time.UTC)
	tests := []struct {
		name         string
		sizeBytes    int64
		wantPrefix   string
		wantDays     int
		standardDays int32
		largeDays    int32
	}{
		{
			name:       "exactly twenty MiB is standard",
			sizeBytes:  20 * 1024 * 1024,
			wantPrefix: TemporaryStandardObjectPrefix,
			wantDays:   DefaultTemporaryExpireDays,
		},
		{
			name:       "over twenty MiB is large",
			sizeBytes:  20*1024*1024 + 1,
			wantPrefix: TemporaryLargeObjectPrefix,
			wantDays:   180,
		},
		{
			name:       "exactly five hundred MiB is accepted",
			sizeBytes:  500 * 1024 * 1024,
			wantPrefix: TemporaryLargeObjectPrefix,
			wantDays:   180,
		},
		{
			name:         "custom large retention",
			sizeBytes:    20*1024*1024 + 1,
			wantPrefix:   TemporaryLargeObjectPrefix,
			wantDays:     365,
			standardDays: 90,
			largeDays:    365,
		},
		{
			name:         "custom standard retention stays independent",
			sizeBytes:    20 * 1024 * 1024,
			wantPrefix:   TemporaryStandardObjectPrefix,
			wantDays:     90,
			standardDays: 90,
			largeDays:    365,
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			storage := &recordingBlobStorage{}
			service := NewService(Dependencies{
				DB:                       openFileTestDB(t),
				Storage:                  storage,
				TemporaryExpireDays:      test.standardDays,
				LargeTemporaryExpireDays: test.largeDays,
				Now:                      func() time.Time { return now },
				NewID:                    uuid.NewString,
			})
			value, err := service.UploadTemporary(context.Background(), UploadTemporaryCommand{
				Content:     strings.NewReader("content does not need to match the declared size in this storage fake"),
				ContentType: "application/octet-stream",
				SizeBytes:   test.sizeBytes,
			})
			if err != nil {
				t.Fatalf("upload temporary file: %v", err)
			}
			if !strings.HasPrefix(value.ObjectKey, test.wantPrefix+"2026/07/15/") {
				t.Fatalf("object key = %q, want prefix %q", value.ObjectKey, test.wantPrefix)
			}
			if want := now.AddDate(0, 0, test.wantDays); !value.ExpiresAt.Equal(want) {
				t.Fatalf("expires at = %v, want %v", value.ExpiresAt, want)
			}
			resolved, err := service.ResolveTemporaryURL(context.Background(), value.ID)
			if err != nil || resolved.FileID != value.ID {
				t.Fatalf("resolve uploaded file = %#v, err = %v", resolved, err)
			}
			now = value.ExpiresAt
			_, err = service.ResolveTemporaryURL(context.Background(), value.ID)
			if ErrorCodeOf(err) != CodeNotFound {
				t.Fatalf("resolve expired file error = %v", err)
			}
			now = value.CreatedAt
			if storage.temporarySize != test.sizeBytes {
				t.Fatalf("storage size = %d, want %d", storage.temporarySize, test.sizeBytes)
			}
		})
	}

	storage := &recordingBlobStorage{}
	service := NewService(Dependencies{DB: openFileTestDB(t), Storage: storage})
	_, err := service.UploadTemporary(context.Background(), UploadTemporaryCommand{
		Content:   strings.NewReader("oversize"),
		SizeBytes: 500*1024*1024 + 1,
	})
	if ErrorCodeOf(err) != CodeRequestTooLarge {
		t.Fatalf("oversize error = %v, code = %q", err, ErrorCodeOf(err))
	}
	if storage.temporaryPutCalled {
		t.Fatal("oversize upload reached blob storage")
	}
}

func TestServiceLimitsReadURLTTLToRemainingFileLifetime(t *testing.T) {
	db := openFileTestDB(t)
	now := time.Date(2026, 7, 15, 6, 30, 0, 0, time.UTC)
	storage := &recordingBlobStorage{presignNow: now}
	service := NewService(Dependencies{DB: db, Storage: storage, Now: func() time.Time { return now }})
	temporaryFile := store.TemporaryFile{
		ID:        uuid.NewString(),
		ObjectKey: TemporaryStandardObjectPrefix + "2026/07/15/near-expiration",
		SizeBytes: 1,
		CreatedAt: now.Add(-time.Hour),
		ExpiresAt: now.Add(90 * time.Minute),
	}
	if err := db.Create(&temporaryFile).Error; err != nil {
		t.Fatalf("create temporary file: %v", err)
	}

	resolved, err := service.ResolveTemporaryURL(context.Background(), temporaryFile.ID)
	if err != nil {
		t.Fatalf("resolve temporary URL: %v", err)
	}
	if storage.presignTTL != 90*time.Minute {
		t.Fatalf("presign TTL = %v, want %v", storage.presignTTL, 90*time.Minute)
	}
	if !resolved.ExpiresAt.Equal(temporaryFile.ExpiresAt) {
		t.Fatalf("resolved URL expires at = %v, want %v", resolved.ExpiresAt, temporaryFile.ExpiresAt)
	}
}

func TestServiceRejectsMissingAndExpiredTemporaryFiles(t *testing.T) {
	db := openFileTestDB(t)
	now := time.Date(2026, 7, 15, 6, 30, 0, 0, time.UTC)
	service := NewService(Dependencies{
		DB:                  db,
		Storage:             &recordingBlobStorage{},
		Now:                 func() time.Time { return now },
		TemporaryExpireDays: 30,
	})

	missingID := uuid.NewString()
	if _, err := service.ResolveTemporaryURL(context.Background(), missingID); ErrorCodeOf(err) != CodeNotFound {
		t.Fatalf("missing error = %v, code = %q", err, ErrorCodeOf(err))
	}

	expired := store.TemporaryFile{
		ID:        uuid.NewString(),
		ObjectKey: "temporary-files/expired",
		SizeBytes: 1,
		CreatedAt: now.AddDate(0, 0, -30),
		ExpiresAt: now.Add(-time.Second),
	}
	if err := db.Create(&expired).Error; err != nil {
		t.Fatalf("create expired file: %v", err)
	}
	if err := service.ValidateTemporaryFiles(context.Background(), []string{expired.ID}); ErrorCodeOf(err) != CodeNotFound {
		t.Fatalf("expired error = %v, code = %q", err, ErrorCodeOf(err))
	}

	if _, err := service.ResolveTemporaryURLs(context.Background(), []string{"invalid"}); ErrorCodeOf(err) != CodeInvalidRequest {
		t.Fatalf("invalid ID error = %v, code = %q", err, ErrorCodeOf(err))
	}
}

func TestServiceUploadsPublicFileWithoutDatabaseRecord(t *testing.T) {
	storage := &recordingBlobStorage{}
	service := NewService(Dependencies{Storage: storage})
	content := []byte("avatar")
	value, err := service.UploadPublic(context.Background(), UploadPublicCommand{
		ObjectKey:   "/avatars/users/user-1/avatar.webp/",
		Content:     bytes.NewReader(content),
		ContentType: "image/webp",
		SizeBytes:   int64(len(content)),
	})
	if err != nil {
		t.Fatalf("upload public file: %v", err)
	}
	if value.ObjectKey != "avatars/users/user-1/avatar.webp" || value.URL != storage.publicURL {
		t.Fatalf("public file = %#v", value)
	}
	if !bytes.Equal(storage.publicContent, content) || storage.publicContentType != "image/webp" {
		t.Fatalf("public upload = %q, type = %q", storage.publicContent, storage.publicContentType)
	}
}

type recordingBlobStorage struct {
	publicContent        []byte
	publicContentType    string
	publicURL            string
	temporaryContent     []byte
	temporaryContentType string
	temporaryKey         string
	temporarySize        int64
	temporaryPutCalled   bool
	presignNow           time.Time
	presignTTL           time.Duration
}

func (s *recordingBlobStorage) PutPublic(_ context.Context, key string, content io.Reader, _ int64, contentType string) (string, error) {
	s.publicContent, _ = io.ReadAll(content)
	s.publicContentType = contentType
	s.publicURL = "https://assets.example.test/public/" + key
	return s.publicURL, nil
}

func (s *recordingBlobStorage) PutTemporary(_ context.Context, key string, content io.Reader, sizeBytes int64, contentType string) error {
	s.temporaryPutCalled = true
	s.temporaryKey = key
	s.temporarySize = sizeBytes
	s.temporaryContent, _ = io.ReadAll(content)
	s.temporaryContentType = contentType
	return nil
}

func (s *recordingBlobStorage) PresignTemporaryReadURL(_ context.Context, key string, ttl time.Duration) (string, time.Time, error) {
	s.presignTTL = ttl
	return "https://assets.example.test/temporary/" + key, s.presignNow.Add(ttl), nil
}

func openFileTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(sqlite.Open("file:"+uuid.NewString()+"?mode=memory&cache=shared"), &gorm.Config{})
	if err != nil {
		t.Fatalf("open database: %v", err)
	}
	if err := db.AutoMigrate(&store.TemporaryFile{}, &store.MessageUIAsset{}, &store.MessageUIAttachment{}); err != nil {
		t.Fatalf("migrate database: %v", err)
	}
	return db
}

type attachmentPolicy struct {
	allowed       bool
	userID, appID string
}

func (p *attachmentPolicy) CanReadMessageAttachment(_ context.Context, userID, _ string, _ int64) (bool, error) {
	p.userID = userID
	return p.allowed, nil
}
func (p *attachmentPolicy) CanReadAppMessageAttachment(_ context.Context, appID, _ string, _ int64) (bool, error) {
	p.appID = appID
	return p.allowed, nil
}

func TestProtectedSigningRequiresApplicationActorAndLiveMessage(t *testing.T) {
	db := openFileTestDB(t)
	if err := db.Exec("CREATE TABLE messages (id text primary key, conversation_id text, seq integer, created_at datetime, revoked_at datetime, deleted_at datetime)").Error; err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	storage := &recordingBlobStorage{presignNow: now}
	policy := &attachmentPolicy{}
	service := NewService(Dependencies{DB: db, Storage: storage, MessageAccess: policy})
	uploaded, err := service.UploadTemporary(t.Context(), UploadTemporaryCommand{Content: strings.NewReader("x"), ContentType: "image/webp", SizeBytes: 1, UIProtected: true})
	if err != nil {
		t.Fatal(err)
	}
	mid := uuid.NewString()
	if err := db.Exec("INSERT INTO messages(id,conversation_id,seq,created_at) VALUES(?,?,?,?)", mid, "conversation", 5, now).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&store.MessageUIAttachment{MessageID: mid, FileID: uploaded.ID}).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := service.ResolveTemporaryURL(t.Context(), uploaded.ID); ErrorCodeOf(err) != CodeNotFound {
		t.Fatalf("unscoped signer issued protected URL: %v", err)
	}
	if _, err := service.ResolveTemporaryURLsForUser(t.Context(), "outsider", []string{uploaded.ID}); ErrorCodeOf(err) != CodeNotFound {
		t.Fatalf("unauthorized actor: %v", err)
	}
	if storage.presignTTL != 0 {
		t.Fatal("signature allocated before authorization")
	}
	policy.allowed = true
	if _, err := service.ResolveTemporaryURLsForUser(t.Context(), "reader", []string{uploaded.ID}); err != nil {
		t.Fatal(err)
	}
	if policy.userID != "reader" {
		t.Fatal("actor identity was not passed to policy")
	}
	if _, err := service.ResolveTemporaryURLsForApp(t.Context(), "app", "wrong-message", []string{uploaded.ID}); ErrorCodeOf(err) != CodeNotFound {
		t.Fatalf("app bypassed referenced message: %v", err)
	}
	if _, err := service.ResolveTemporaryURLsForApp(t.Context(), "app", mid, []string{uploaded.ID}); err != nil {
		t.Fatal(err)
	}
	if policy.appID != "app" {
		t.Fatal("app policy not applied")
	}
	if err := db.Exec("UPDATE messages SET revoked_at=? WHERE id=?", now, mid).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := service.ResolveTemporaryURLsForUser(t.Context(), "reader", []string{uploaded.ID}); ErrorCodeOf(err) != CodeNotFound {
		t.Fatalf("revoked reference remained readable: %v", err)
	}
}

func TestProtectedSigningFailsClosedWhenAccessDependencyIsMissing(t *testing.T) {
	db := openFileTestDB(t)
	storage := &recordingBlobStorage{}
	service := NewService(Dependencies{DB: db, Storage: storage})
	file, err := service.UploadTemporary(t.Context(), UploadTemporaryCommand{Content: strings.NewReader("x"), ContentType: "image/webp", SizeBytes: 1, UIProtected: true})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.ResolveTemporaryURLsForUser(t.Context(), "reader", []string{file.ID}); ErrorCodeOf(err) != CodeNotFound {
		t.Fatalf("missing policy allowed UI asset: %v", err)
	}
	if storage.presignTTL != 0 {
		t.Fatal("signature issued without policy")
	}
}
