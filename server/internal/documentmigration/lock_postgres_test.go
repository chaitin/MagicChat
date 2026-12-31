package documentmigration

import (
	"os"
	"strings"
	"testing"

	"app/internal/store"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

func TestPostgresSourceFence(t *testing.T) {
	dsn := os.Getenv("DOCUMENT_MIGRATION_TEST_DSN")
	if dsn == "" {
		t.Skip("set DOCUMENT_MIGRATION_TEST_DSN to an isolated PostgreSQL database")
	}
	db, err := store.OpenPostgres(dsn)
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, _ := db.DB()
	defer sqlDB.Close()
	schema := "migration_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if err := db.Exec("CREATE SCHEMA " + schema).Error; err != nil {
		t.Fatal(err)
	}
	defer db.Exec("DROP SCHEMA " + schema + " CASCADE")
	for _, table := range []string{"projects", "project_groups", "documents", "document_collab_states", "document_office_contents", "document_office_revisions", "document_office_sessions", "document_external_bindings", "temporary_files"} {
		if err := db.Exec("CREATE TABLE " + schema + "." + table + "(id int)").Error; err != nil {
			t.Fatal(err)
		}
	}
	tx := db.Begin()
	if tx.Error != nil {
		t.Fatal(tx.Error)
	}
	defer tx.Rollback()
	if err := tx.Exec("SET LOCAL search_path TO " + schema).Error; err != nil {
		t.Fatal(err)
	}
	if err := LockSource(tx); err != nil {
		t.Fatal(err)
	}
	other := db.Begin()
	if other.Error != nil {
		t.Fatal(other.Error)
	}
	defer other.Rollback()
	if err := other.Exec("SET LOCAL search_path TO " + schema).Error; err != nil {
		t.Fatal(err)
	}
	if err := LockSource(other); err == nil {
		t.Fatal("concurrent migrator accepted")
	}
	other.Rollback()
	err = db.Transaction(func(writer *gorm.DB) error {
		if err := writer.Exec("SET LOCAL lock_timeout = '100ms'").Error; err != nil {
			return err
		}
		return writer.Exec("INSERT INTO " + schema + ".documents VALUES(1)").Error
	})
	if err == nil || !strings.Contains(err.Error(), "lock timeout") {
		t.Fatalf("legacy writes not fenced: %v", err)
	}
	if err := tx.Rollback().Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("INSERT INTO " + schema + ".documents VALUES(1)").Error; err != nil {
		t.Fatalf("source not released: %v", err)
	}
}
