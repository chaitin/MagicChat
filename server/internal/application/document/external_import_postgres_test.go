package document

import (
	"bytes"
	"context"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"app/internal/config"
	"app/internal/store"
	"github.com/google/uuid"
)

type concurrentImportStorage struct {
	*memoryOfficeStorage
	arrived chan struct{}
	release chan struct{}
}

func (s *concurrentImportStorage) PutPrivate(ctx context.Context, key string, data []byte) error {
	s.arrived <- struct{}{}
	select {
	case <-s.release:
	case <-ctx.Done():
		return ctx.Err()
	}
	return s.memoryOfficeStorage.PutPrivate(ctx, key, data)
}

func TestPostgresConcurrentExternalImports(t *testing.T) {
	dsn := os.Getenv("POSTGRES_TEST_DSN")
	if dsn == "" {
		t.Skip("POSTGRES_TEST_DSN not configured")
	}
	base, err := store.OpenPostgres(dsn)
	if err != nil {
		t.Fatal(err)
	}
	baseSQL, _ := base.DB()
	t.Cleanup(func() { baseSQL.Close() })
	schema := "external_import_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if err := base.Exec("CREATE SCHEMA " + schema).Error; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := base.Exec("DROP SCHEMA " + schema + " CASCADE").Error; err != nil {
			t.Error(err)
		}
	})
	if strings.HasPrefix(dsn, "postgres://") || strings.HasPrefix(dsn, "postgresql://") {
		u, err := url.Parse(dsn)
		if err != nil {
			t.Fatal(err)
		}
		q := u.Query()
		q.Set("search_path", schema)
		u.RawQuery = q.Encode()
		dsn = u.String()
	} else {
		dsn += " search_path=" + schema
	}
	db, err := store.OpenPostgres(dsn)
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, _ := db.DB()
	t.Cleanup(func() { sqlDB.Close() })
	if err := store.RunPostgresMigrations(db, "../../../migrations"); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	owner := insertDocumentTestUser(t, db, "import-race@example.com", now)
	project := insertDocumentTestProject(t, db, owner, "Imports", now)
	login := store.UserSession{ID: uuid.NewString(), UserID: owner.ID, TokenHash: strings.Repeat("b", 64), CreatedAt: now, LastSeenAt: now, ExpiresAt: now.Add(time.Hour)}
	if err := db.Create(&login).Error; err != nil {
		t.Fatal(err)
	}
	const workers = 8
	storage := &concurrentImportStorage{memoryOfficeStorage: &memoryOfficeStorage{data: map[string][]byte{}}, arrived: make(chan struct{}, workers), release: make(chan struct{})}
	service := NewService(Dependencies{DB: db, Provider: NewExternalDocumentService(db, config.MagicDocConfig{Enabled: true, ExternalURL: "https://docs.example"}, storage)})
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := ImportCommand{AccountID: owner.ID, SessionID: login.ID, ProjectID: project.ID, IdempotencyKey: uuid.NewString(), FileName: "concurrent.pdf", Data: []byte("%PDF-1.7 concurrent source")}
	type result struct {
		doc Document
		err error
	}
	results := make(chan result, workers)
	for range workers {
		go func() { doc, err := service.ImportFile(ctx, cmd); results <- result{doc, err} }()
	}
	for range workers {
		select {
		case <-storage.arrived:
		case <-ctx.Done():
			t.Fatal("imports did not all pass their initial lookup")
		}
	}
	// Release all callers together so real PostgreSQL transactions contend
	// for the project row and the immutable idempotency record.
	close(storage.release)
	var id string
	for range workers {
		var r result
		select {
		case r = <-results:
		case <-ctx.Done():
			t.Fatal("concurrent imports did not complete")
		}
		if r.err != nil {
			t.Fatal("concurrent import failed", r.err)
		}
		if id == "" {
			id = r.doc.ID
		}
		if id != r.doc.ID {
			t.Fatal("same key created different documents")
		}
	}
	var documents, records, contributors int64
	if err := db.Model(&store.Document{}).Count(&documents).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&store.DocumentOfficeIdempotency{}).Count(&records).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&store.DocumentContributor{}).Count(&contributors).Error; err != nil {
		t.Fatal(err)
	}
	if documents != 1 || records != 1 || contributors != 1 {
		t.Fatalf("duplicate rows: %d %d %d", documents, records, contributors)
	}
	data, _, err := service.provider.ExternalDownload(ctx, owner.ID, id)
	if err != nil || !bytes.Equal(data, cmd.Data) {
		t.Fatal("import source not preserved", err)
	}
}
