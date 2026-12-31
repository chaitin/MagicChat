package document

import (
	"context"
	"testing"

	"app/internal/config"
	"app/internal/store"
	"github.com/google/uuid"
)

func TestExternalCreateUsesImmutableRequestFingerprint(t *testing.T) {
	_, _, db, owner, login, project, blobs := officeFixture(t)
	service := NewService(Dependencies{DB: db, Provider: NewExternalDocumentService(db, config.MagicDocConfig{Enabled: true, ExternalURL: "https://docs.example"}, blobs)})
	ctx := context.Background()
	folder := func(title string) Document {
		t.Helper()
		d, err := service.Create(ctx, CreateCommand{AccountID: owner.ID, ProjectID: project.ID, Kind: Field[string]{Present: true, Value: KindFolder}, Title: Field[string]{Present: true, Value: title}})
		if err != nil {
			t.Fatal(err)
		}
		return d
	}
	a, b := folder("A"), folder("B")
	cmd := CreateCommand{AccountID: owner.ID, SessionID: login.ID, ProjectID: project.ID, IdempotencyKey: uuid.NewString(), Kind: Field[string]{Present: true, Value: KindDocument}, Title: Field[string]{Present: true, Value: "Original"}, ParentID: Field[string]{Present: true, Value: a.ID}}
	doc, err := service.Create(ctx, cmd)
	if err != nil {
		t.Fatal(err)
	}
	var record store.DocumentOfficeIdempotency
	if err := db.First(&record, "result_id = ?", doc.ID).Error; err != nil {
		t.Fatal(err)
	}
	version := doc.MetadataVersion
	if _, err := service.Update(ctx, UpdateCommand{AccountID: owner.ID, DocumentID: doc.ID, Title: Field[string]{Present: true, Value: "Renamed"}, ExpectedVersion: &version}); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Move(ctx, MoveCommand{AccountID: owner.ID, DocumentID: doc.ID, ParentID: Field[string]{Present: true, Value: b.ID}}); err != nil {
		t.Fatal(err)
	}
	retry, err := service.Create(ctx, cmd)
	if err != nil || retry.ID != doc.ID || retry.Title != "Renamed" || retry.ParentID == nil || *retry.ParentID != b.ID {
		t.Fatalf("identical retry after rename/move: %#v %v", retry, err)
	}
	for _, mutate := range []func(*CreateCommand){
		func(c *CreateCommand) { c.ParentID.Value = b.ID },
		func(c *CreateCommand) { c.ParentID = Field[string]{} },
		func(c *CreateCommand) { c.Title.Value = "Renamed" },
		func(c *CreateCommand) { c.DocumentType = Field[string]{Present: true, Value: "markdown"} },
		func(c *CreateCommand) { c.ProjectID = uuid.NewString() },
	} {
		changed := cmd
		mutate(&changed)
		if _, err := service.Create(ctx, changed); ErrorCodeOf(err) != CodeConflict {
			t.Fatalf("changed request accepted: %v", err)
		}
	}
	var retained store.DocumentOfficeIdempotency
	if err := db.First(&retained, "id = ?", record.ID).Error; err != nil || retained.RequestHash != record.RequestHash {
		t.Fatal("request fingerprint mutated", err)
	}
	var count int64
	db.Model(&store.Document{}).Where("kind = ?", KindDocument).Count(&count)
	if count != 1 {
		t.Fatalf("created %d documents", count)
	}
	if _, err := service.Delete(ctx, GetCommand{AccountID: owner.ID, DocumentID: doc.ID}); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Create(ctx, cmd); ErrorCodeOf(err) != CodeNotFound {
		t.Fatal("retry resurrected deleted document", err)
	}
}

func TestExternalCreateRollsBackFingerprintWithFailedCreation(t *testing.T) {
	_, _, db, owner, login, project, blobs := officeFixture(t)
	service := NewService(Dependencies{DB: db, Provider: NewExternalDocumentService(db, config.MagicDocConfig{Enabled: true, ExternalURL: "https://docs.example"}, blobs)})
	cmd := CreateCommand{AccountID: owner.ID, SessionID: login.ID, ProjectID: project.ID, IdempotencyKey: uuid.NewString(), Kind: Field[string]{Present: true, Value: KindDocument}, Title: Field[string]{Present: true, Value: "Retry"}, ParentID: Field[string]{Present: true, Value: uuid.NewString()}}
	if _, err := service.Create(context.Background(), cmd); err == nil {
		t.Fatal("invalid parent accepted")
	}
	var count int64
	db.Model(&store.DocumentOfficeIdempotency{}).Count(&count)
	if count != 0 {
		t.Fatal("failed creation recorded a successful fingerprint")
	}
	cmd.ParentID = Field[string]{}
	doc, err := service.Create(context.Background(), cmd)
	if err != nil {
		t.Fatal(err)
	}
	cmd.ParentID = Field[string]{Present: true, Null: true}
	retry, err := service.Create(context.Background(), cmd)
	if err != nil || retry.ID != doc.ID {
		t.Fatal("equivalent root parent did not retry", err)
	}
	// A pre-upgrade deterministic ID has no immutable request record. Fail
	// explicitly instead of inferring a request from its current metadata.
	if err := db.Where("result_id = ?", doc.ID).Delete(&store.DocumentOfficeIdempotency{}).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := service.Create(context.Background(), cmd); ErrorCodeOf(err) != CodeConflict {
		t.Fatal("legacy key without fingerprint accepted or failed internally", err)
	}
}
