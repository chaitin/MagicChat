package store

import (
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestPostgresMagicDocMigrationAndConstraints(t *testing.T) {
	dsn := os.Getenv("POSTGRES_TEST_DSN")
	if dsn == "" {
		t.Skip("POSTGRES_TEST_DSN not configured")
	}
	base, err := OpenPostgres(dsn)
	if err != nil {
		t.Fatal(err)
	}
	schema := "magicdoc_test_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if err = base.Exec("CREATE SCHEMA " + quotePostgresTestIdentifier(schema)).Error; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { base.Exec("DROP SCHEMA " + quotePostgresTestIdentifier(schema) + " CASCADE") })
	testDSN, err := postgresDSNWithSearchPath(dsn, schema)
	if err != nil {
		t.Fatal(err)
	}
	db, err := OpenPostgres(testDSN)
	if err != nil {
		t.Fatal(err)
	}
	if err = runPostgresTestMigrationsTo(db, 58); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	u := User{ID: uuid.NewString(), Email: "magicdoc-postgres@example.com", Name: "Office", Avatar: DefaultUserAvatar, PasswordHash: "hash", Status: UserStatusActive, CreatedAt: now, UpdatedAt: now}
	if err = db.Create(&u).Error; err != nil {
		t.Fatal(err)
	}
	p := Project{ID: uuid.NewString(), Name: "Office", OwnerUserID: u.ID, CreatedByUserID: u.ID, CreatedAt: now, UpdatedAt: now}
	if err = db.Create(&p).Error; err != nil {
		t.Fatal(err)
	}
	docID, folderID := uuid.NewString(), uuid.NewString()
	if err = db.Exec("INSERT INTO documents(id,project_id,kind,document_type,title,created_by_user_id,updated_by_user_id,created_at,updated_at) VALUES(?,?,'document','document','Old',?,?,?,?),(?,?,'folder',NULL,'Folder',?,?,?,?)", docID, p.ID, u.ID, u.ID, now, now, folderID, p.ID, u.ID, u.ID, now, now).Error; err != nil {
		t.Fatal(err)
	}
	if err = runPostgresTestMigrationsTo(db, 59); err != nil {
		t.Fatal(err)
	}
	var doc, folder Document
	if err = db.First(&doc, "id = ?", docID).Error; err != nil {
		t.Fatal(err)
	}
	db.First(&folder, "id = ?", folderID)
	if doc.ContentEngine == nil || *doc.ContentEngine != "yjs" || folder.ContentEngine != nil {
		t.Fatal("incorrect backfill")
	}
	snapshot := DocumentCollabState{DocumentID: doc.ID, YDocState: []byte{0, 0}, StateRevision: 7, SchemaVersion: 1, UpdatedAt: now}
	if err = db.Create(&snapshot).Error; err != nil {
		t.Fatal("Go snapshot model does not match the collaboration SQL schema", err)
	}
	var restored DocumentCollabState
	if err = db.First(&restored, "document_id = ?", doc.ID).Error; err != nil || len(restored.YDocState) != 2 || restored.StateRevision != 7 {
		t.Fatal("Go could not read the actual ydoc_state column", restored, err)
	}
	if err = db.Model(&folder).Update("content_engine", "magicdoc").Error; err == nil {
		t.Fatal("folder engine constraint missing")
	}
	r := DocumentOfficeRevision{ID: uuid.NewString(), DocumentID: doc.ID, RevisionNo: 1, ObjectKey: "private/first.docx", SHA256: strings.Repeat("a", 64), SizeBytes: 10, Source: "create", CreatedAt: now}
	if err = db.Create(&r).Error; err != nil {
		t.Fatal(err)
	}
	room := DocumentOfficeSession{ID: uuid.NewString(), DocumentID: doc.ID, DocumentKey: "key1", Generation: 1, ContentEpoch: 1, BaseRevisionID: r.ID, LastSavedRevisionID: r.ID, State: "opening", CreatedAt: now, UpdatedAt: now}
	if err = db.Create(&room).Error; err != nil {
		t.Fatal(err)
	}
	other := room
	other.ID = uuid.NewString()
	other.DocumentKey = "key2"
	other.Generation = 2
	if err = db.Create(&other).Error; err == nil {
		t.Fatal("parallel room permitted")
	}
	if err = db.Create(&DocumentOfficeContent{DocumentID: doc.ID, CurrentRevisionID: r.ID, CurrentSessionID: &room.ID}).Error; err != nil {
		t.Fatal(err)
	}
	if err = db.Model(&doc).Update("content_engine", "magicdoc").Error; err != nil {
		t.Fatal(err)
	}
	if err = runPostgresTestMigrationsDownTo(db, 58); err == nil {
		t.Fatal("destructive downgrade permitted")
	}
}

func TestPostgresMagicDocRollbackWithLegacyEvents(t *testing.T) {
	dsn := os.Getenv("POSTGRES_TEST_DSN")
	if dsn == "" {
		t.Skip("POSTGRES_TEST_DSN not configured")
	}
	base, err := OpenPostgres(dsn)
	if err != nil {
		t.Fatal(err)
	}
	baseSQL, err := base.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { baseSQL.Close() })
	for _, legacyEvents := range []bool{false, true} {
		name := "current_schema"
		if legacyEvents {
			name = "legacy_events_schema"
		}
		t.Run(name, func(t *testing.T) {
			schema := "magicdoc_rollback_" + strings.ReplaceAll(uuid.NewString(), "-", "")
			if err := base.Exec("CREATE SCHEMA " + quotePostgresTestIdentifier(schema)).Error; err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { base.Exec("DROP SCHEMA " + quotePostgresTestIdentifier(schema) + " CASCADE") })
			testDSN, err := postgresDSNWithSearchPath(dsn, schema)
			if err != nil {
				t.Fatal(err)
			}
			db, err := OpenPostgres(testDSN)
			if err != nil {
				t.Fatal(err)
			}
			sqlDB, err := db.DB()
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { sqlDB.Close() })
			if err = runPostgresTestMigrationsTo(db, 59); err != nil {
				t.Fatal(err)
			}
			if legacyEvents {
				// An already-applied migration 59 retains this table and its
				// foreign keys; Goose does not rerun an edited Up section.
				if err = db.Exec(`CREATE TABLE document_office_events (
 id text PRIMARY KEY, session_id uuid NOT NULL REFERENCES document_office_sessions(id) ON DELETE CASCADE,
 participant_id uuid NOT NULL REFERENCES document_office_participants(id), occurred_at timestamptz NOT NULL, created_at timestamptz NOT NULL
)`).Error; err != nil {
					t.Fatal(err)
				}
				if err = runPostgresTestMigrationsTo(db, 59); err != nil {
					t.Fatal(err)
				}
			}
			if err = runPostgresTestMigrationsDownTo(db, 58); err != nil {
				t.Fatal("MagicDoc rollback failed", err)
			}
			for _, table := range []string{"document_office_events", "document_office_participants", "document_office_sessions", "document_office_revisions"} {
				if db.Migrator().HasTable(table) {
					t.Errorf("rollback retained %s", table)
				}
			}
			if !db.Migrator().HasTable("documents") || db.Migrator().HasColumn("documents", "content_engine") {
				t.Fatal("rollback did not restore the pre-MagicDoc document schema")
			}
			if err = runPostgresTestMigrationsTo(db, 59); err != nil {
				t.Fatal("could not reapply MagicDoc migration", err)
			}
		})
	}
}
