package document

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"app/internal/config"
	"app/internal/store"
	"github.com/google/uuid"
)

// Exercise the provider boundary with real HTTP requests. Source updates happen
// after remote creation but before the local binding can commit.
func TestExternalCreationReconciliation(t *testing.T) {
	for _, backend := range []string{"sqlite", "postgres"} {
		for _, format := range []string{"md", "rich", "xlsx"} {
			for _, scenario := range []string{"changed source", "changed state only", "same source", "unmarked orphan"} {
				t.Run(backend+"/"+format+"/"+scenario, func(t *testing.T) {
					runExternalCreationReconciliation(t, backend == "postgres", format, scenario)
				})
			}
		}
	}
}

func runExternalCreationReconciliation(t *testing.T, postgres bool, format, scenario string) {
	t.Helper()
	db, owner, login, project, blobs := externalBindingFixture(t, postgres)
	ctx := context.Background()
	family := map[string]string{"md": "markdown", "rich": "document", "xlsx": "spreadsheet"}[format]
	engine := EngineYjs
	if format == "xlsx" {
		engine = EngineMagicDoc
	}
	doc := store.Document{ID: uuid.NewString(), ProjectID: project.ID, Kind: KindDocument,
		DocumentType: &family, ContentEngine: &engine, FileType: format, Title: strings.Repeat("测", 150),
		SchemaVersion: 1, ContentEpoch: 1, MetadataVersion: 1,
		CreatedByUserID: owner.ID, UpdatedByUserID: owner.ID, CreatedAt: time.Now(), UpdatedAt: time.Now()}
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	check(db.Create(&doc).Error)
	v1, v2 := []byte("body v1"), []byte("body v2")
	if format == "rich" {
		v1 = []byte(`{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"v1"}]}]}`)
		v2 = bytes.ReplaceAll(v1, []byte("v1"), []byte("v2"))
	}
	if scenario == "changed state only" {
		v2 = bytes.Clone(v1)
	}
	state := store.DocumentCollabState{DocumentID: doc.ID, YDocState: []byte("Yjs v1"), StateRevision: 1, SchemaVersion: 1, UpdatedAt: time.Now()}
	seed := ExternalSeed{StateSHA256: digest(state.YDocState)}
	if format == "xlsx" {
		revision := store.DocumentOfficeRevision{ID: uuid.NewString(), DocumentID: doc.ID, RevisionNo: 1,
			ObjectKey: "source/v1.xlsx", SHA256: digest(v1), SizeBytes: int64(len(v1)), Source: "create", CreatedAt: time.Now()}
		check(blobs.PutPrivate(ctx, revision.ObjectKey, v1))
		check(db.Create(&revision).Error)
		check(db.Create(&store.DocumentOfficeContent{DocumentID: doc.ID, CurrentRevisionID: revision.ID}).Error)
		seed = ExternalSeed{}
	} else {
		check(db.Create(&state).Error)
		if format == "md" {
			text := string(v1)
			seed.Markdown = &text
		} else {
			seed.RichContent = v1
		}
	}

	changeSource := func() error {
		if scenario == "same source" {
			return db.Model(&doc).Update("metadata_version", 2).Error
		}
		if format == "xlsx" {
			revision := store.DocumentOfficeRevision{ID: uuid.NewString(), DocumentID: doc.ID, RevisionNo: 2,
				ObjectKey: "source/v2.xlsx", SHA256: digest(v2), SizeBytes: int64(len(v2)), Source: "upload", CreatedAt: time.Now()}
			if err := blobs.PutPrivate(ctx, revision.ObjectKey, v2); err != nil {
				return err
			}
			if err := db.Create(&revision).Error; err != nil {
				return err
			}
			return db.Model(&store.DocumentOfficeContent{}).Where("document_id = ?", doc.ID).Update("current_revision_id", revision.ID).Error
		}
		return db.Model(&state).Updates(store.DocumentCollabState{YDocState: []byte("Yjs v2"), StateRevision: 2}).Error
	}

	var mu sync.Mutex
	remoteID := strings.Repeat("c", 32)
	name := ""
	var remoteContent []byte
	uploads := 0
	if scenario == "unmarked orphan" {
		name = "mc-" + doc.ID + "." + format
		if format == "rich" {
			name = "Old title [" + doc.ID + "]"
		}
		remoteContent = bytes.Clone(v1)
	}
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if r.Method == "GET" {
			switch r.URL.Path {
			case "/example/files/", "/studio/api/markdown/", "/studio/api/documents/":
				list := []map[string]string{}
				if name != "" {
					list = append(list, map[string]string{"id": remoteID, "name": name, "title": name})
				}
				json.NewEncoder(w).Encode(list)
			case "/example/editor":
				fmt.Fprintf(w, `config = {"editorConfig":{"embedded":{"saveUrl":"http://localhost/example/download?fileName=%s"}}};`, name)
			case "/example/download":
				w.Write(remoteContent)
			default:
				if format == "md" {
					json.NewEncoder(w).Encode(map[string]string{"text": string(remoteContent)})
				} else {
					json.NewEncoder(w).Encode(map[string]any{"content": json.RawMessage(remoteContent)})
				}
			}
			return
		}
		if format == "xlsx" {
			file, header, err := r.FormFile("uploadedFile")
			if err != nil {
				t.Error(err)
				w.WriteHeader(400)
				return
			}
			defer file.Close()
			name = header.Filename
			remoteContent, _ = io.ReadAll(file)
		} else {
			var body struct {
				Name    string          `json:"name"`
				Text    string          `json:"text"`
				Content json.RawMessage `json:"content"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
				w.WriteHeader(400)
				return
			}
			name = body.Name
			remoteContent = []byte(body.Text)
			if format == "rich" {
				remoteContent = bytes.Clone(body.Content)
				if len([]rune(name)) > 160 {
					t.Error("rich name exceeds provider limit")
				}
			}
		}
		uploads++
		if err := changeSource(); err != nil {
			t.Error(err)
			w.WriteHeader(500)
			return
		}
		json.NewEncoder(w).Encode(map[string]string{"id": remoteID, "filename": name})
	}))
	defer remote.Close()
	service := NewExternalDocumentService(db, config.MagicDocConfig{Enabled: true, ExternalURL: remote.URL}, blobs)
	if _, err := service.ExternalSession(ctx, owner.ID, login.ID, doc.ID, seed); ErrorCodeOf(err) != CodeConflict {
		t.Fatal("initial creation did not reject changed snapshot/unverified orphan", err)
	}
	if (scenario == "changed source" || scenario == "changed state only") && format != "xlsx" {
		seed.StateSHA256 = digest([]byte("Yjs v2"))
		if scenario == "changed state only" {
			// Identical exported bytes do not make a different Yjs snapshot the
			// creation source of the earlier remote document.
		} else if format == "md" {
			text := string(v2)
			seed.Markdown = &text
		} else {
			seed.RichContent = v2
		}
	}
	if scenario == "same source" {
		// New metadata is safe, and current remote bytes need not match the seed.
		check(db.Model(&doc).Update("title", "Renamed").Error)
		mu.Lock()
		remoteContent = []byte("collaborator edits")
		if format == "rich" {
			remoteContent = bytes.ReplaceAll(v1, []byte("v1"), []byte("collaborator edits"))
		}
		mu.Unlock()
	}
	for range 2 {
		_, err := service.ExternalSession(ctx, owner.ID, login.ID, doc.ID, seed)
		if scenario == "same source" {
			check(err)
		} else if ErrorCodeOf(err) != CodeConflict {
			t.Fatal("retry adopted a different or unknown creation source", err)
		}
	}
	var current store.Document
	check(db.First(&current, "id = ?", doc.ID).Error)
	var count int64
	check(db.Model(&store.DocumentExternalBinding{}).Where("document_id = ?", doc.ID).Count(&count).Error)
	if scenario == "same source" {
		if *current.ContentEngine != EngineExternal || count != 1 {
			t.Fatal("same-source recovery failed", current, count)
		}
		var binding store.DocumentExternalBinding
		check(db.First(&binding, "document_id = ?", doc.ID).Error)
		if binding.SourceSHA256 != digest(v1) {
			t.Fatal("creation checksum changed to edited remote bytes", binding)
		}
		data, _, err := service.ExternalDownload(ctx, owner.ID, doc.ID)
		check(err)
		if !bytes.Contains(data, []byte("collaborator edits")) {
			t.Fatal("recovery lost collaborator edits", string(data))
		}
	} else if *current.ContentEngine != engine || count != 0 {
		t.Fatal("conflict switched authority or persisted a binding", current, count)
	}
	mu.Lock()
	defer mu.Unlock()
	expectedUploads := 1
	if scenario == "unmarked orphan" {
		expectedUploads = 0
	}
	if uploads != expectedUploads {
		t.Fatal("retry created another remote copy", uploads)
	}
}
