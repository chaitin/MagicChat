package store

import (
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestPostgresDocumentFormatsAndBrowserSessionRevocation(t *testing.T) {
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
	schema := "document_formats_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if err = base.Exec("CREATE SCHEMA " + quotePostgresTestIdentifier(schema)).Error; err != nil {
		t.Fatal(err)
	}
	defer base.Exec("DROP SCHEMA " + quotePostgresTestIdentifier(schema) + " CASCADE")
	target, err := postgresDSNWithSearchPath(dsn, schema)
	if err != nil {
		t.Fatal(err)
	}
	db, err := OpenPostgres(target)
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, _ := db.DB()
	defer sqlDB.Close()
	if err = runPostgresTestMigrationsTo(db, 61); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	user := User{ID: uuid.NewString(), Email: "format-test@example.com", Name: "Formats", Avatar: DefaultUserAvatar, PasswordHash: "hash", Status: UserStatusActive, CreatedAt: now, UpdatedAt: now}
	if err = db.Create(&user).Error; err != nil {
		t.Fatal(err)
	}
	project := Project{ID: uuid.NewString(), Name: "Formats", OwnerUserID: user.ID, CreatedByUserID: user.ID, CreatedAt: now, UpdatedAt: now}
	if err = db.Create(&project).Error; err != nil {
		t.Fatal(err)
	}
	engine, kind := "magicdoc", "spreadsheet"
	doc := Document{ID: uuid.NewString(), ProjectID: project.ID, Kind: "document", DocumentType: &kind, FileType: "xlsx", ContentEngine: &engine, ContentEpoch: 1, MetadataVersion: 1, SchemaVersion: 1, Title: "Sheet", CreatedByUserID: user.ID, UpdatedByUserID: user.ID, CreatedAt: now, UpdatedAt: now}
	if err = db.Create(&doc).Error; err != nil {
		t.Fatal(err)
	}
	wrong := doc
	wrong.ID = uuid.NewString()
	wrong.FileType = "docx"
	if err = db.Create(&wrong).Error; err == nil {
		t.Fatal("cross-family storage format accepted")
	}
	parent := UserSession{ID: uuid.NewString(), UserID: user.ID, TokenHash: strings.Repeat("a", 64), ExpiresAt: now.Add(time.Hour), CreatedAt: now, LastSeenAt: now}
	if err = db.Create(&parent).Error; err != nil {
		t.Fatal(err)
	}
	child := parent
	child.ID = uuid.NewString()
	child.TokenHash = strings.Repeat("b", 64)
	child.ParentSessionID = &parent.ID
	if err = db.Create(&child).Error; err != nil {
		t.Fatal(err)
	}
	if err = db.Delete(&parent).Error; err != nil {
		t.Fatal(err)
	}
	var remaining int64
	db.Model(&UserSession{}).Where("id=?", child.ID).Count(&remaining)
	if remaining != 0 {
		t.Fatal("browser session survived native revocation")
	}
	if err = runPostgresTestMigrationsDownTo(db, 59); err == nil {
		t.Fatal("downgrade accepted existing spreadsheet")
	}
}
