package store

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

func TestRunGooseMigrationsAppliesSQLMigrations(t *testing.T) {
	db := openUnmigratedTestDB(t)
	migrationsDir := t.TempDir()
	writeTestMigration(t, migrationsDir, "00001_create_widgets.sql", `-- +goose Up
CREATE TABLE widgets (
  id integer PRIMARY KEY,
  name text NOT NULL
);
INSERT INTO widgets (id, name) VALUES (1, 'alpha');

-- +goose Down
DROP TABLE widgets;
`)

	if err := RunGooseMigrations(db, "sqlite3", migrationsDir); err != nil {
		t.Fatalf("RunGooseMigrations() error = %v", err)
	}

	var widgetCount int64
	if err := db.Table("widgets").Count(&widgetCount).Error; err != nil {
		t.Fatalf("count widgets: %v", err)
	}
	if widgetCount != 1 {
		t.Fatalf("widgets count = %d, want 1", widgetCount)
	}

	var versionCount int64
	if err := db.Table("goose_db_version").Where("version_id = ?", 1).Count(&versionCount).Error; err != nil {
		t.Fatalf("count goose version: %v", err)
	}
	if versionCount != 1 {
		t.Fatalf("goose version count = %d, want 1", versionCount)
	}
}

func TestRunGooseMigrationsReturnsMigrationErrors(t *testing.T) {
	db := openUnmigratedTestDB(t)
	missingDir := filepath.Join(t.TempDir(), "missing")

	err := RunGooseMigrations(db, "sqlite3", missingDir)
	if err == nil {
		t.Fatal("RunGooseMigrations() error = nil, want error")
	}
	if !strings.Contains(err.Error(), "run goose migrations") {
		t.Fatalf("RunGooseMigrations() error = %q, want run goose migrations context", err.Error())
	}
}

func TestFindMigrationsDirFindsRepositoryMigrations(t *testing.T) {
	dir, err := FindMigrationsDir()
	if err != nil {
		t.Fatalf("FindMigrationsDir() error = %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "00001_init_schema.sql")); err != nil {
		t.Fatalf("stat first migration: %v", err)
	}
}

func openUnmigratedTestDB(t *testing.T) *gorm.DB {
	t.Helper()

	db, err := gorm.Open(sqlite.Open("file:"+uuid.NewString()+"?mode=memory&cache=shared"), &gorm.Config{})
	if err != nil {
		t.Fatalf("open sqlite db: %v", err)
	}

	return db
}

func writeTestMigration(t *testing.T, dir string, name string, content string) {
	t.Helper()

	if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0o600); err != nil {
		t.Fatalf("write test migration: %v", err)
	}
}

func TestSingleDocumentURLMigrationPreservesAccessAndDisabledModules(t *testing.T) {
	testSingleDocumentURLMigration(t, openUnmigratedTestDB(t), "sqlite3")
}

func TestPostgresSingleDocumentURLMigrationPreservesBindings(t *testing.T) {
	dsn := os.Getenv("POSTGRES_TEST_DSN")
	if dsn == "" {
		t.Skip("POSTGRES_TEST_DSN not configured")
	}
	base, err := OpenPostgres(dsn)
	if err != nil {
		t.Fatal(err)
	}
	baseSQL, _ := base.DB()
	defer baseSQL.Close()
	schema := "document_url_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if err := base.Exec("CREATE SCHEMA " + schema).Error; err != nil {
		t.Fatal(err)
	}
	defer base.Exec("DROP SCHEMA " + schema + " CASCADE")
	testDSN, err := postgresDSNWithSearchPath(dsn, schema)
	if err != nil {
		t.Fatal(err)
	}
	db, err := OpenPostgres(testDSN)
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, _ := db.DB()
	defer sqlDB.Close()
	testSingleDocumentURLMigration(t, db, "postgres")
}

func testSingleDocumentURLMigration(t *testing.T, db *gorm.DB, dialect string) {
	t.Helper()
	if err := db.Exec("CREATE TABLE app_settings (id integer PRIMARY KEY, document_service_url text, document_public_url text)").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("INSERT INTO app_settings VALUES (1, 'http://internal', 'https://docs.example'), (2, '', 'https://disabled.example'), (3, 'https://direct.example', ''), (4, NULL, NULL), (5, NULL, 'https://public.example')").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`CREATE TABLE document_external_bindings (
  document_id text PRIMARY KEY, service_url text NOT NULL, remote_key text NOT NULL,
  source_sha256 text NOT NULL, created_at timestamp NOT NULL, UNIQUE(service_url, remote_key)
)`).Error; err != nil {
		t.Fatal(err)
	}
	bindings := []DocumentExternalBinding{
		{DocumentID: uuid.NewString(), ServiceURL: "http://internal", RemoteKey: "existing-document", SourceSHA256: "source-digest"},
		{DocumentID: uuid.NewString(), ServiceURL: "http://internal", RemoteKey: "another-document", SourceSHA256: "another-digest"},
		{DocumentID: uuid.NewString(), ServiceURL: "https://direct.example", RemoteKey: "unchanged-document"},
		{DocumentID: uuid.NewString(), ServiceURL: "https://unrelated.example", RemoteKey: "other-service-document"},
	}
	for i := range bindings {
		bindings[i].CreatedAt = time.Date(2026, time.December, 1, 0, 0, 0, 0, time.UTC)
	}
	if err := db.Create(&bindings).Error; err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile("../../migrations/00079_single_document_service_url.sql")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	writeTestMigration(t, dir, "00001_single_document_service_url.sql", string(raw))
	if err := RunGooseMigrations(db, dialect, dir); err != nil {
		t.Fatal(err)
	}
	var rows []struct {
		ID                 int
		DocumentServiceURL *string
	}
	if err := db.Table("app_settings").Order("id").Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if len(rows) != 5 {
		t.Fatalf("row count: %d", len(rows))
	}
	expected := []string{"https://docs.example", "", "https://direct.example", "", "https://public.example"}
	for i, row := range rows {
		if i == 3 {
			if row.DocumentServiceURL != nil {
				t.Fatal("environment fallback was lost")
			}
			continue
		}
		if row.DocumentServiceURL == nil || *row.DocumentServiceURL != expected[i] {
			t.Fatalf("row %d: %+v", row.ID, row.DocumentServiceURL)
		}
	}
	if db.Migrator().HasColumn("app_settings", "document_public_url") {
		t.Fatal("duplicate document address remains")
	}
	for i, original := range bindings {
		var migrated DocumentExternalBinding
		if err := db.First(&migrated, "document_id = ?", original.DocumentID).Error; err != nil {
			t.Fatal(err)
		}
		if i < 2 {
			original.ServiceURL = "https://docs.example"
		}
		if !migrated.CreatedAt.Equal(original.CreatedAt) {
			t.Fatalf("binding timestamp changed: got %v, want %v", migrated.CreatedAt, original.CreatedAt)
		}
		migrated.CreatedAt = original.CreatedAt
		if migrated != original {
			t.Fatalf("binding mismatch: got %+v, want %+v", migrated, original)
		}
	}
}
