package document

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"app/internal/config"
	"app/internal/store"
	"github.com/google/uuid"
)

func TestNativeRichRebindUsesLatestSourceAndPreservesRecoveryData(t *testing.T) {
	_, _, db, owner, login, project, blobs := officeFixture(t)
	latest := blankDOCX()
	key := "mc-legacy.docx"
	richID := strings.Repeat("a", 32)
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/example/editor":
			fmt.Fprintf(w, `config = {"editorConfig":{"embedded":{"saveUrl":"http://localhost/example/download?fileName=%s"}}};`, key)
		case "/example/download":
			w.Write(latest)
		case "/studio/api/documents/" + richID:
			json.NewEncoder(w).Encode(map[string]any{"name": "Latest", "content": map[string]any{"type": "doc", "content": []any{map[string]any{"type": "paragraph", "content": []any{map[string]string{"type": "text", "text": "Latest remote edits"}}}}}})
		default:
			w.WriteHeader(404)
		}
	}))
	defer remote.Close()
	office := NewExternalDocumentService(db, config.MagicDocConfig{Enabled: true, ExternalURL: remote.URL}, blobs)
	service := NewService(Dependencies{DB: db, Provider: office})
	doc, err := service.Create(context.Background(), CreateCommand{AccountID: owner.ID, SessionID: login.ID, ProjectID: project.ID, Kind: Field[string]{Present: true, Value: KindDocument}, Title: Field[string]{Present: true, Value: "Native"}})
	if err != nil {
		t.Fatal(err)
	}
	db.Model(&store.Document{}).Where("id = ?", doc.ID).Update("file_type", "docx")
	db.Create(&store.DocumentExternalBinding{DocumentID: doc.ID, ServiceURL: remote.URL, RemoteKey: key, SourceSHA256: digest([]byte("old source")), CreatedAt: office.now()})
	command := RichRebindCommand{SourceSHA256: digest([]byte("stale snapshot")), RemoteKey: "rich:" + richID}
	if _, err := office.RebindNativeRich(context.Background(), owner.ID, login.ID, doc.ID, command); ErrorCodeOf(err) != CodeConflict {
		t.Fatal("stale source accepted", err)
	}
	var count int64
	db.Model(&store.DocumentExternalMigration{}).Count(&count)
	if count != 0 {
		t.Fatal("failed conversion published audit")
	}
	command.SourceSHA256 = digest(latest)
	opened, err := office.RebindNativeRich(context.Background(), owner.ID, login.ID, doc.ID, command)
	if err != nil {
		t.Fatal(err)
	}
	if opened.URL != remote.URL+"/studio/?doc="+richID {
		t.Fatal(opened)
	}
	var audit store.DocumentExternalMigration
	db.First(&audit, "document_id = ?", doc.ID)
	if audit.PreviousKey != key || audit.SourceSHA256 != digest(latest) {
		t.Fatal(audit)
	}
	if digest(blobs.data[audit.BackupObjectKey]) != digest(latest) {
		t.Fatal("source backup lost")
	}
	if len(blobs.data[audit.BackupObjectKey+".rich.json"]) == 0 {
		t.Fatal("target snapshot lost")
	}
	again, err := office.RebindNativeRich(context.Background(), owner.ID, login.ID, doc.ID, command)
	if err != nil || again.RemoteKey != opened.RemoteKey {
		t.Fatal("retry", err)
	}
	db.Model(&store.DocumentExternalMigration{}).Count(&count)
	if count != 1 {
		t.Fatal("duplicate migration")
	}
	// Uploaded Word files retain their Office format.
	var imported store.Document
	db.First(&imported, "id = ?", doc.ID)
	imported.ID = uuid.NewString()
	imported.OriginalObjectKey = "original.docx"
	db.Create(&imported)
	if _, err := office.RebindNativeRich(context.Background(), owner.ID, login.ID, imported.ID, command); ErrorCodeOf(err) != CodeInvalidRequest {
		t.Fatal("uploaded Word converted", err)
	}
}
