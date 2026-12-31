package document

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"app/internal/config"
	"app/internal/store"
)

func TestLegacyRichMigrationUsesStructuredContentDirectly(t *testing.T) {
	_, service, db, owner, _, project, blobs := officeFixture(t)
	doc, err := seedLegacyDocument(context.Background(), service, CreateCommand{AccountID: owner.ID, ProjectID: project.ID, Kind: Field[string]{Present: true, Value: KindDocument}, DocumentType: Field[string]{Present: true, Value: "markdown"}, Title: Field[string]{Present: true, Value: "Legacy"}})
	if err != nil {
		t.Fatal(err)
	}
	var stored store.Document
	db.First(&stored, "id = ?", doc.ID)
	kind := "document"
	stored.DocumentType = &kind
	state := store.DocumentCollabState{DocumentID: doc.ID, YDocState: []byte("original Yjs snapshot"), StateRevision: 1, SchemaVersion: 1, UpdatedAt: time.Now()}
	db.Create(&state)
	office := NewExternalDocumentService(db, config.MagicDocConfig{Enabled: true, ExternalURL: "http://docs.example"}, blobs)
	content := json.RawMessage(`{"type":"doc","content":[{"type":"heading","attrs":{"level":2},"content":[{"type":"text","text":"Keep native structure"}]}]}`)
	data, format, err := office.externalSource(context.Background(), db, stored, ExternalSeed{StateSHA256: digest(state.YDocState), RichContent: content})
	if err != nil || format != "rich" || string(data) != string(content) {
		t.Fatal("native structure changed", format, err)
	}
	if _, _, err := office.externalSource(context.Background(), db, stored, ExternalSeed{StateSHA256: digest(state.YDocState), RichContent: json.RawMessage(`{"type":"invalid"}`)}); ErrorCodeOf(err) != CodeInvalidRequest {
		t.Fatal("invalid rich schema accepted", err)
	}
}

func TestUnopenedLegacyRichUsesNativeContent(t *testing.T) {
	_, _, db, _, _, _, blobs := officeFixture(t)
	office := NewExternalDocumentService(db, config.MagicDocConfig{Enabled: true, ExternalURL: "http://docs.example"}, blobs)
	kind, engine := "document", EngineYjs
	doc := store.Document{ID: "unopened-legacy-rich", DocumentType: &kind, ContentEngine: &engine}
	data, format, err := office.externalSource(context.Background(), db, doc, ExternalSeed{})
	if err != nil || format != "rich" {
		t.Fatal("unopened legacy rich must remain native", format, err)
	}
	if err := validateRichContent(data); err != nil {
		t.Fatal(err)
	}
}
