package store

import (
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestPostgresDocumentWorkspaceCleanupRetainsMigrationSources(t *testing.T) {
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
	schema := "workspace_cleanup_" + strings.ReplaceAll(uuid.NewString(), "-", "")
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
	if err := runPostgresTestMigrationsTo(db, 64); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	owner := User{ID: uuid.NewString(), Email: uuid.NewString() + "@example.com", Name: "Owner", Avatar: DefaultUserAvatar, PasswordHash: "hash", Status: UserStatusActive, CreatedAt: now, UpdatedAt: now}
	if err := db.Create(&owner).Error; err != nil {
		t.Fatal(err)
	}
	project := Project{ID: uuid.NewString(), Name: "Source", OwnerUserID: owner.ID, CreatedByUserID: owner.ID, CreatedAt: now, UpdatedAt: now}
	if err := db.Create(&project).Error; err != nil {
		t.Fatal(err)
	}
	family, engine := "document", "yjs"
	doc := Document{ID: uuid.NewString(), ProjectID: project.ID, Kind: "document", DocumentType: &family, ContentEngine: &engine, Title: "Source", CreatedByUserID: owner.ID, UpdatedByUserID: owner.ID, CreatedAt: now, UpdatedAt: now}
	if err := db.Create(&doc).Error; err != nil {
		t.Fatal(err)
	}
	state := DocumentCollabState{DocumentID: doc.ID, YDocState: []byte("persisted Yjs source"), StateRevision: 8, SchemaVersion: 1, UpdatedAt: now}
	if err := db.Create(&state).Error; err != nil {
		t.Fatal(err)
	}
	revision := DocumentOfficeRevision{ID: uuid.NewString(), DocumentID: doc.ID, RevisionNo: 1, ObjectKey: "source/history.docx", SHA256: strings.Repeat("a", 64), SizeBytes: 100, Source: "create", CreatedAt: now}
	if err := db.Create(&revision).Error; err != nil {
		t.Fatal(err)
	}
	if err := runPostgresTestMigrationsTo(db, 65); err != nil {
		t.Fatal(err)
	}
	var view, index, grants *string
	if err := db.Raw("SELECT to_regclass('document_message_access')::text, to_regclass('messages_document_card_url_index')::text, to_regclass('document_share_grants')::text").Row().Scan(&view, &index, &grants); err != nil {
		t.Fatal(err)
	}
	if view != nil || index != nil || grants != nil {
		t.Fatal("chat authorization objects remain", view, index, grants)
	}
	var restored DocumentCollabState
	if err := db.First(&restored, "document_id = ?", doc.ID).Error; err != nil {
		t.Fatal(err)
	}
	if string(restored.YDocState) != string(state.YDocState) || restored.StateRevision != 8 {
		t.Fatal("historical source changed")
	}
	var saved DocumentOfficeRevision
	if err := db.First(&saved, "id = ?", revision.ID).Error; err != nil || saved.ObjectKey != revision.ObjectKey {
		t.Fatal("Office migration source lost", err)
	}
}
