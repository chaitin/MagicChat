package document

import (
	"bytes"
	"context"
	"encoding/json"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"app/internal/config"
	"app/internal/store"
	"github.com/google/uuid"
)

type overlappingImportStorage struct {
	*memoryOfficeStorage
	calls            atomic.Int32
	entered, release chan struct{}
}

func (s *overlappingImportStorage) PutPrivate(ctx context.Context, key string, data []byte) error {
	if s.calls.Add(1) == 1 {
		close(s.entered)
		select {
		case <-s.release:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	return s.memoryOfficeStorage.PutPrivate(ctx, key, data)
}

func TestOverlappingExternalImportsReconcileInsideCreation(t *testing.T) {
	for _, changed := range []bool{false, true} {
		t.Run(map[bool]string{false: "identical source", true: "different source"}[changed], func(t *testing.T) {
			_, _, db, owner, login, project, blobs := officeFixture(t)
			storage := &overlappingImportStorage{memoryOfficeStorage: blobs, entered: make(chan struct{}), release: make(chan struct{})}
			var release sync.Once
			releaseFirst := func() { release.Do(func() { close(storage.release) }) }
			t.Cleanup(releaseFirst)
			office := NewExternalDocumentService(db, config.MagicDocConfig{Enabled: true, ExternalURL: "https://docs.example"}, storage)
			service := NewService(Dependencies{DB: db, Provider: office})
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			cmd := ImportCommand{AccountID: owner.ID, SessionID: login.ID, ProjectID: project.ID, IdempotencyKey: uuid.NewString(), FileName: "shared.pdf", Data: []byte("%PDF-1.7 first source")}
			type result struct {
				doc Document
				err error
			}
			first := make(chan result, 1)
			go func() { doc, err := service.ImportFile(ctx, cmd); first <- result{doc, err} }()
			select {
			case <-storage.entered:
			case <-ctx.Done():
				t.Fatal("first import did not reach source storage")
			}
			// Finish the second import while the first is still storing its
			// source, ensuring both passed their initial idempotency lookup.
			secondCmd := cmd
			if changed {
				secondCmd.Data = []byte("%PDF-1.7 second source")
			}
			second, err := service.ImportFile(ctx, secondCmd)
			if err != nil {
				t.Fatal("second import", err)
			}
			releaseFirst()
			var earlier result
			select {
			case earlier = <-first:
			case <-ctx.Done():
				t.Fatal("first import did not finish")
			}
			if changed {
				if ErrorCodeOf(earlier.err) != CodeConflict {
					t.Fatal("different overlapping import did not conflict", earlier.err)
				}
			} else if earlier.err != nil || earlier.doc.ID != second.ID {
				t.Fatalf("identical overlap: %s %s %v", earlier.doc.ID, second.ID, earlier.err)
			}
			var documents, records, contributors int64
			db.Model(&store.Document{}).Count(&documents)
			db.Model(&store.DocumentOfficeIdempotency{}).Count(&records)
			db.Model(&store.DocumentContributor{}).Count(&contributors)
			if documents != 1 || records != 1 || contributors != 1 {
				t.Fatalf("duplicate results: documents=%d records=%d contributors=%d", documents, records, contributors)
			}
			data, _, err := office.ExternalDownload(ctx, owner.ID, second.ID)
			if err != nil || !bytes.Equal(data, secondCmd.Data) {
				t.Fatal("winner source changed", err)
			}
			version := second.MetadataVersion
			if _, err := service.Update(ctx, UpdateCommand{AccountID: owner.ID, DocumentID: second.ID, Title: Field[string]{Present: true, Value: "Renamed"}, ExpectedVersion: &version}); err != nil {
				t.Fatal(err)
			}
			retry, err := service.ImportFile(ctx, secondCmd)
			if err != nil || retry.ID != second.ID || retry.Title != "Renamed" {
				t.Fatal("retry after rename", retry, err)
			}
			if storage.calls.Load() != 2 {
				t.Fatal("retry rewrote source")
			}
			secondCmd.ParentID = uuid.NewString()
			if _, err := service.ImportFile(ctx, secondCmd); ErrorCodeOf(err) != CodeConflict {
				t.Fatal("changed parent reused import key", err)
			}
			if storage.calls.Load() != 2 {
				t.Fatal("conflicting retry wrote source")
			}
		})
	}
}

func TestExternalBlankCreationValidatesInitialFile(t *testing.T) {
	for _, kind := range []string{"document", "markdown", "spreadsheet", "presentation", "pdf", "diagram"} {
		t.Run(kind, func(t *testing.T) {
			_, _, db, owner, login, project, blobs := officeFixture(t)
			office := NewExternalDocumentService(db, config.MagicDocConfig{Enabled: true, ExternalURL: "https://docs.example"}, blobs)
			service := NewService(Dependencies{DB: db, Provider: office})
			doc, err := service.Create(context.Background(), CreateCommand{AccountID: owner.ID, SessionID: login.ID, ProjectID: project.ID, IdempotencyKey: uuid.NewString(), Kind: Field[string]{Present: true, Value: KindDocument}, DocumentType: Field[string]{Present: true, Value: kind}, Title: Field[string]{Present: true, Value: "Blank"}})
			if kind == "pdf" || kind == "diagram" {
				if ErrorCodeOf(err) != CodeInvalidRequest {
					t.Fatal("unsupported blank accepted", doc, err)
				}
				var documents, records int64
				db.Model(&store.Document{}).Count(&documents)
				db.Model(&store.DocumentOfficeIdempotency{}).Count(&records)
				if documents != 0 || records != 0 || len(blobs.data) != 0 {
					t.Fatal("unsupported blank persisted data")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			data, _, err := office.ExternalDownload(context.Background(), owner.ID, doc.ID)
			if err != nil {
				t.Fatal("created document has no downloadable initial content", err)
			}
			if kind == "document" {
				var envelope struct{ Content json.RawMessage }
				if err := json.Unmarshal(data, &envelope); err != nil {
					t.Fatal(err)
				}
				if err := validateRichContent(envelope.Content); err != nil {
					t.Fatal(err)
				}
			} else if kind != "markdown" {
				if err := validateOfficeFile(data, defaultFileType(kind)); err != nil {
					t.Fatal(err)
				}
			}
		})
	}
}

func TestExistingExternalImportRetriesUseImmutableSource(t *testing.T) {
	_, _, db, owner, login, project, blobs := officeFixture(t)
	service := NewService(Dependencies{DB: db, Provider: NewExternalDocumentService(db, config.MagicDocConfig{Enabled: true, ExternalURL: "https://docs.example"}, blobs)})
	cmd := ImportCommand{AccountID: owner.ID, SessionID: login.ID, ProjectID: project.ID, IdempotencyKey: uuid.NewString(), FileName: "old.pdf", Data: []byte("%PDF-1.7 legacy source")}
	doc, err := service.ImportFile(context.Background(), cmd)
	if err != nil {
		t.Fatal(err)
	}
	version := doc.MetadataVersion
	if _, err := service.Update(context.Background(), UpdateCommand{AccountID: owner.ID, DocumentID: doc.ID, Title: Field[string]{Present: true, Value: "Current title"}, ExpectedVersion: &version}); err != nil {
		t.Fatal(err)
	}
	if err := db.Where("result_id = ?", doc.ID).Delete(&store.DocumentOfficeIdempotency{}).Error; err != nil {
		t.Fatal(err)
	}
	retry, err := service.ImportFile(context.Background(), cmd)
	if err != nil || retry.ID != doc.ID || retry.Title != "Current title" {
		t.Fatal("pre-upgrade import retry failed", retry, err)
	}
	var records int64
	db.Model(&store.DocumentOfficeIdempotency{}).Count(&records)
	if records != 0 {
		t.Fatal("inferred original title/parent fingerprint from current metadata")
	}
	cmd.Data = []byte("%PDF-1.7 different source")
	if _, err := service.ImportFile(context.Background(), cmd); ErrorCodeOf(err) != CodeConflict {
		t.Fatal("legacy key accepted changed source", err)
	}
}
