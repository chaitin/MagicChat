package document

import (
	"context"
	"testing"
	"time"

	"app/internal/config"
	"app/internal/store"
)

func TestExternalModeRenamesUnmigratedYjsWithoutChangingSource(t *testing.T) {
	for _, kind := range []string{"document", "markdown"} {
		t.Run(kind, func(t *testing.T) {
			_, _, db, owner, _, project, blobs := officeFixture(t)
			ctx := context.Background()
			legacy := NewService(Dependencies{DB: db})
			doc, err := seedLegacyDocument(ctx, legacy, CreateCommand{AccountID: owner.ID, ProjectID: project.ID, Kind: Field[string]{Present: true, Value: KindDocument}, DocumentType: Field[string]{Present: true, Value: kind}, Title: Field[string]{Present: true, Value: "Before"}})
			if err != nil {
				t.Fatal(err)
			}
			source := store.DocumentCollabState{DocumentID: doc.ID, YDocState: []byte("original Yjs state"), StateRevision: 1, SchemaVersion: 1, UpdatedAt: time.Now()}
			if err := db.Create(&source).Error; err != nil {
				t.Fatal(err)
			}
			external := NewService(Dependencies{DB: db, Provider: NewExternalDocumentService(db, config.MagicDocConfig{Enabled: true, ExternalURL: "http://docs.example"}, blobs)})
			list, err := external.List(ctx, ListCommand{AccountID: owner.ID, ProjectID: project.ID})
			if err != nil || len(list) != 1 || !list[0].ExternalService {
				t.Fatal("directory needs external service routing", list, err)
			}
			cmd := UpdateCommand{AccountID: owner.ID, DocumentID: doc.ID, Title: Field[string]{Present: true, Value: "After"}}
			if _, err := external.Update(ctx, cmd); ErrorCodeOf(err) != CodeConflict {
				t.Fatal("unversioned rename accepted", err)
			}
			version := doc.MetadataVersion
			cmd.ExpectedVersion = &version

			renamed, err := external.Update(ctx, cmd)
			if err != nil || renamed.Title != "After" || renamed.MetadataVersion != version+1 {
				t.Fatal(renamed, err)
			}
			if _, err := external.Update(ctx, cmd); ErrorCodeOf(err) != CodeConflict {
				t.Fatal("stale rename accepted", err)
			}
			var retained store.DocumentCollabState
			db.First(&retained, "document_id = ?", doc.ID)
			if string(retained.YDocState) != string(source.YDocState) || retained.StateRevision != source.StateRevision {
				t.Fatal("rename changed original collaborative state")
			}
		})
	}
}
