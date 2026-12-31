package documentmigration

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"app/internal/store"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

func TestPersistentFenceSurvivesProcessAndFinalizes(t *testing.T) {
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
	schema := "persistent_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if err := db.Exec("CREATE SCHEMA " + schema).Error; err != nil {
		t.Fatal(err)
	}
	defer db.Exec("DROP SCHEMA " + schema + " CASCADE")
	transaction := func(work func(*gorm.DB) error) error {
		return db.Transaction(func(tx *gorm.DB) error {
			if err := tx.Exec("SET LOCAL search_path TO " + schema).Error; err != nil {
				return err
			}
			return work(tx)
		})
	}
	dir, err := store.FindMigrationsDir()
	if err != nil {
		t.Fatal(err)
	}
	script, err := os.ReadFile(filepath.Join(dir, "00082_document_migration_fence.sql"))
	if err != nil {
		t.Fatal(err)
	}
	up := strings.Split(string(script), "-- +goose Down")[0]
	err = transaction(func(tx *gorm.DB) error {
		for _, statement := range []string{
			"CREATE TABLE projects(id uuid primary key,name text,deleted_at timestamptz)",
			"CREATE TABLE documents(id uuid primary key,project_id uuid,title text)",
			"CREATE TABLE project_groups(project_id uuid,conversation_id uuid)",
			"CREATE TABLE temporary_files(id uuid)",
		} {
			if err := tx.Exec(statement).Error; err != nil {
				return err
			}
		}
		for _, table := range []string{"document_collab_states", "document_office_contents", "document_office_revisions", "document_office_sessions", "document_external_bindings"} {
			if err := tx.Exec("CREATE TABLE " + table + "(document_id uuid,id uuid)").Error; err != nil {
				return err
			}
		}
		if err := tx.Exec(up).Error; err != nil {
			return err
		}
		if err := tx.Exec("INSERT INTO projects(id,name)VALUES(?,'source')", projectID).Error; err != nil {
			return err
		}
		return tx.Exec("INSERT INTO documents(id,project_id,title)VALUES(?,?,'original')", documentID, projectID).Error
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := transaction(func(tx *gorm.DB) error {
		if err := LockSource(tx); err != nil {
			return err
		}
		return Freeze(tx, instanceID, []string{projectID})
	}); err != nil {
		t.Fatal(err)
	}
	// The freeze transaction is gone: fresh ordinary connections must still fail.
	for _, statement := range []string{
		"UPDATE documents SET title='lost edits'",
		"DELETE FROM documents",
		"UPDATE projects SET name='changed'",
		"INSERT INTO project_groups VALUES('" + projectID + "','" + ownerID + "')",
		"INSERT INTO document_collab_states(document_id)VALUES('" + documentID + "')",
		"INSERT INTO document_office_revisions(document_id)VALUES('" + documentID + "')",
		"INSERT INTO document_office_contents(document_id)VALUES('" + documentID + "')",
		"INSERT INTO document_office_sessions(document_id)VALUES('" + documentID + "')",
		"INSERT INTO document_external_bindings(document_id)VALUES('" + documentID + "')",
	} {
		if err := transaction(func(tx *gorm.DB) error { return tx.Exec(statement).Error }); err == nil || !strings.Contains(err.Error(), "migration source is frozen") {
			t.Fatalf("fence bypassed: %s: %v", statement, err)
		}
	}
	if err := transaction(func(tx *gorm.DB) error { return Freeze(tx, creatorID, []string{projectID}) }); err == nil {
		t.Fatal("source instance was replaced")
	}
	if err := transaction(func(tx *gorm.DB) error { return Abort(tx, instanceID, []string{projectID}) }); err != nil {
		t.Fatal(err)
	}
	if err := transaction(func(tx *gorm.DB) error { return tx.Exec("UPDATE documents SET title='resumed'").Error }); err != nil {
		t.Fatal("abort did not restore writes", err)
	}
	if err := transaction(func(tx *gorm.DB) error {
		if err := LockSource(tx); err != nil {
			return err
		}
		return Freeze(tx, instanceID, []string{projectID})
	}); err != nil {
		t.Fatal(err)
	}
	if err := transaction(func(tx *gorm.DB) error {
		return tx.Exec("UPDATE document_migration_projects SET publication_started=true WHERE project_id=?", projectID).Error
	}); err != nil {
		t.Fatal(err)
	}
	if err := transaction(func(tx *gorm.DB) error { return Abort(tx, instanceID, []string{projectID}) }); err == nil {
		t.Fatal("publication intent lost on abort")
	}
	finish := func(target string) error {
		return transaction(func(tx *gorm.DB) error {
			if err := LockSource(tx); err != nil {
				return err
			}
			return Complete(tx, instanceID, target, strings.Repeat("a", 64), []string{projectID})
		})
	}
	if err := finish("https://docs.invalid"); err != nil {
		t.Fatal(err)
	}
	if err := finish("https://docs.invalid"); err != nil {
		t.Fatal("idempotent finalize", err)
	}
	for _, receipt := range []struct {
		target, sha string
		allowed     bool
	}{
		{"https://docs.invalid", strings.Repeat("a", 64), true},
		{"https://other.invalid", strings.Repeat("a", 64), false},
		{"https://docs.invalid", strings.Repeat("b", 64), false},
	} {
		err := transaction(func(tx *gorm.DB) error {
			return RequireFrozen(tx, instanceID, receipt.target, receipt.sha, []string{projectID})
		})
		if (err == nil) != receipt.allowed {
			t.Fatalf("completed import receipt accepted=%v: %v", receipt.allowed, err)
		}
	}
	if err := transaction(func(tx *gorm.DB) error { return Abort(tx, instanceID, []string{projectID}) }); err == nil {
		t.Fatal("completed project aborted")
	}
	if err := finish("https://other.invalid"); err == nil {
		t.Fatal("finalize changed target")
	}
	if err := transaction(func(tx *gorm.DB) error { return tx.Exec("UPDATE documents SET title='late callback'").Error }); err == nil {
		t.Fatal("completed source accepted writes")
	}
	if err := transaction(func(tx *gorm.DB) error { return tx.Exec("UPDATE projects SET name='business continues'").Error }); err != nil {
		t.Fatal("unrelated project metadata blocked", err)
	}
	if err := transaction(func(tx *gorm.DB) error { return tx.Exec("DELETE FROM projects").Error }); err == nil {
		t.Fatal("migrated source removed")
	}
}
