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

func TestExternalDocumentLifecycleRetainsIDsPermissionsAndRemoteAuthority(t *testing.T) {
	_, _, db, owner, login, project, blobs := officeFixture(t)
	var mu sync.Mutex
	files := map[string][]byte{}
	md := map[string]string{}
	rich := map[string]json.RawMessage{}
	uploads := 0
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
			t.Error("MagicChat credentials leaked to remote")
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/studio/api/documents/":
			if r.Method == "GET" {
				json.NewEncoder(w).Encode([]any{})
				return
			}
			var input struct {
				Content json.RawMessage `json:"content"`
			}
			json.NewDecoder(r.Body).Decode(&input)
			id := strings.ReplaceAll(uuid.NewString(), "-", "")
			rich[id] = input.Content
			json.NewEncoder(w).Encode(map[string]string{"id": id})
		case "/example/files/":
			list := []map[string]string{}
			for name := range files {
				list = append(list, map[string]string{"title": name})
			}
			json.NewEncoder(w).Encode(list)
		case "/example/upload":
			file, header, err := r.FormFile("uploadedFile")
			if err != nil {
				t.Error(err)
				w.WriteHeader(400)
				return
			}
			defer file.Close()
			files[header.Filename], _ = io.ReadAll(file)
			uploads++
			json.NewEncoder(w).Encode(map[string]string{"filename": header.Filename})
		case "/example/editor":
			name := r.URL.Query().Get("fileName")
			fmt.Fprintf(w, "<script>config = {\"editorConfig\":{\"embedded\":{\"saveUrl\":\"http://localhost/example/download?fileName=%s&token=signed\"}}};</script>", name)
		case "/example/download":
			if r.URL.Query().Get("token") != "signed" {
				w.WriteHeader(403)
				return
			}
			w.Write(files[r.URL.Query().Get("fileName")])
		case "/studio/api/markdown/":
			if r.Method == "GET" {
				list := []map[string]string{}
				for key := range md {
					list = append(list, map[string]string{"id": key, "name": "elsewhere.md"})
				}
				json.NewEncoder(w).Encode(list)
				return
			}
			var body struct{ Name, Text string }
			json.NewDecoder(r.Body).Decode(&body)
			id := strings.ReplaceAll(uuid.NewString(), "-", "")
			md[id] = body.Text
			json.NewEncoder(w).Encode(map[string]string{"id": id})
		default:
			if strings.HasPrefix(r.URL.Path, "/studio/api/documents/") {
				json.NewEncoder(w).Encode(map[string]any{"content": rich[strings.TrimPrefix(r.URL.Path, "/studio/api/documents/")]})
				return
			}
			if strings.HasPrefix(r.URL.Path, "/studio/api/markdown/") {
				json.NewEncoder(w).Encode(map[string]string{"text": md[strings.TrimPrefix(r.URL.Path, "/studio/api/markdown/")]})
				return
			}
			w.WriteHeader(404)
		}
	}))
	defer remote.Close()
	office := NewExternalDocumentService(db, config.MagicDocConfig{Enabled: true, ExternalURL: remote.URL}, blobs)
	service := NewService(Dependencies{DB: db, Provider: office})
	ctx := context.Background()
	for _, family := range []string{"document", "markdown", "spreadsheet", "presentation"} {
		key := uuid.NewString()
		cmd := CreateCommand{AccountID: owner.ID, SessionID: login.ID, ProjectID: project.ID, IdempotencyKey: key, Kind: Field[string]{Present: true, Value: KindDocument}, DocumentType: Field[string]{Present: true, Value: family}, Title: Field[string]{Present: true, Value: "External"}}
		doc, err := service.Create(ctx, cmd)
		if err != nil {
			t.Fatal(err)
		}
		if doc.ContentEngine == nil || *doc.ContentEngine != EngineExternal {
			t.Fatal("wrong engine")
		}
		again, err := service.Create(ctx, cmd)
		if err != nil || again.ID != doc.ID {
			t.Fatal("create idempotency", err)
		}
		beforeOpen, name, err := office.ExternalDownload(ctx, owner.ID, doc.ID)
		if err != nil || !strings.HasPrefix(name, "External.") {
			t.Fatal("download before first open", name, err)
		}
		if family == "document" && (!strings.HasSuffix(name, ".json") || !bytes.Contains(beforeOpen, []byte(`"content"`))) {
			t.Fatal("unopened native rich download lost structured content", name)
		}
		var bindings int64
		db.Model(&store.DocumentExternalBinding{}).Where("document_id = ?", doc.ID).Count(&bindings)
		if bindings != 0 {
			t.Fatal("download unexpectedly created a remote binding")
		}
		opened, err := office.ExternalSession(ctx, owner.ID, login.ID, doc.ID, ExternalSeed{})
		if err != nil {
			t.Fatal(err)
		}
		if !strings.HasPrefix(opened.URL, remote.URL+"/studio/?") || opened.RemoteAuth {
			t.Fatal(opened)
		}
		if family == "document" && (doc.FileType != "rich" || !strings.HasPrefix(opened.RemoteKey, "rich:") || !strings.Contains(opened.URL, "?doc=")) {
			t.Fatal("native rich created as an Office file", doc, opened)
		}
		repeated, err := office.ExternalSession(ctx, owner.ID, login.ID, doc.ID, ExternalSeed{})
		if err != nil || repeated.RemoteKey != opened.RemoteKey {
			t.Fatal("open idempotency", err)
		}
		data, name, err := office.ExternalDownload(ctx, owner.ID, doc.ID)
		if err != nil || !strings.HasPrefix(name, "External.") {
			t.Fatal("download", name, err)
		}
		if family != "markdown" && len(data) == 0 {
			t.Fatal("empty Office download")
		}
		recipient := insertDocumentTestUser(t, db, family+"-recipient@example.com", time.Now())
		recipientLogin := store.UserSession{ID: uuid.NewString(), UserID: recipient.ID, TokenHash: uuid.NewString(), ExpiresAt: time.Now().Add(time.Hour), CreatedAt: time.Now(), LastSeenAt: time.Now()}
		db.Create(&recipientLogin)
		shared, err := office.ExternalSession(ctx, recipient.ID, recipientLogin.ID, doc.ID, ExternalSeed{})
		if err != nil || shared.RemoteKey != opened.RemoteKey {
			t.Fatal("link did not resolve the provider resource", err)
		}
		if _, _, err := office.ExternalDownload(ctx, recipient.ID, doc.ID); ErrorCodeOf(err) != CodeNotFound {
			t.Fatal("source download bypassed project access", err)
		}
		other := NewExternalDocumentService(db, config.MagicDocConfig{Enabled: true, ExternalURL: "http://other.example"}, blobs)
		if _, err := other.ExternalSession(ctx, owner.ID, login.ID, doc.ID, ExternalSeed{}); ErrorCodeOf(err) != CodeConflict {
			t.Fatal("service change silently rebound document", err)
		}
	}
	if uploads != 2 {
		t.Fatal("duplicate uploads", uploads)
	}
	for _, ext := range []string{"pdf", "vsdx", "csv", "docx"} {
		input := []byte("external-import-" + ext)
		doc, err := service.ImportFile(ctx, ImportCommand{AccountID: owner.ID, SessionID: login.ID, ProjectID: project.ID, IdempotencyKey: uuid.NewString(), FileName: "Imported." + ext, Data: input})
		if err != nil {
			t.Fatal(err)
		}
		beforeOpen, name, err := office.ExternalDownload(ctx, owner.ID, doc.ID)
		if err != nil || !bytes.Equal(beforeOpen, input) || !strings.HasSuffix(name, "."+ext) {
			t.Fatal("unopened import download changed bytes or format", name, err)
		}
		if _, err := office.ExternalSession(ctx, owner.ID, login.ID, doc.ID, ExternalSeed{}); err != nil {
			t.Fatal(err)
		}
		output, _, err := office.ExternalDownload(ctx, owner.ID, doc.ID)
		if err != nil || !bytes.Equal(input, output) {
			t.Fatal("import bytes lost", err)
		}
	}
}

func TestExternalMigrationPreservesLegacySnapshotAndRejectsLiveRoom(t *testing.T) {
	_, service, db, owner, login, project, blobs := officeFixture(t)
	doc := createOffice(t, service, owner, login, project)
	revision := store.DocumentOfficeRevision{ID: uuid.NewString(), DocumentID: doc.ID, RevisionNo: 1, ObjectKey: "history/source.docx", SHA256: digest(blankDOCX()), SizeBytes: int64(len(blankDOCX())), Source: "create", CreatedAt: time.Now()}
	db.Create(&revision)
	blobs.PutPrivate(context.Background(), revision.ObjectKey, blankDOCX())
	room := store.DocumentOfficeSession{ID: uuid.NewString(), DocumentID: doc.ID, DocumentKey: uuid.NewString(), Generation: 1, State: "active", CreatedAt: time.Now(), UpdatedAt: time.Now()}
	db.Create(&room)
	db.Create(&store.DocumentOfficeContent{DocumentID: doc.ID, CurrentRevisionID: revision.ID, CurrentSessionID: &room.ID})
	db.Model(&store.Document{}).Where("id = ?", doc.ID).Update("content_engine", EngineMagicDoc)
	external := NewExternalDocumentService(db, config.MagicDocConfig{Enabled: true, ExternalURL: "http://unreachable.invalid"}, blobs)
	if _, err := external.ExternalSession(context.Background(), owner.ID, login.ID, doc.ID, ExternalSeed{}); ErrorCodeOf(err) != CodeConflict {
		t.Fatal("live room migrated", err)
	}
	var current store.Document
	db.First(&current, "id = ?", doc.ID)
	if *current.ContentEngine != EngineMagicDoc {
		t.Fatal("failed migration switched authority")
	}
	var count int64
	db.Model(&store.DocumentOfficeRevision{}).Where("document_id = ?", doc.ID).Count(&count)
	if count != 1 {
		t.Fatal("source snapshot lost")
	}
	if room.ID == "" {
		t.Fatal("missing legacy room")
	}
	md, err := seedLegacyDocument(context.Background(), service, CreateCommand{AccountID: owner.ID, ProjectID: project.ID, Kind: Field[string]{Present: true, Value: KindDocument}, DocumentType: Field[string]{Present: true, Value: "markdown"}, Title: Field[string]{Present: true, Value: "Preserved Markdown"}})
	if err != nil {
		t.Fatal(err)
	}
	state := store.DocumentCollabState{DocumentID: md.ID, YDocState: []byte("new snapshot"), StateRevision: 2, SchemaVersion: 1, UpdatedAt: time.Now()}
	if err := db.Create(&state).Error; err != nil {
		t.Fatal(err)
	}
	text := "stale body"
	if _, err := external.ExternalSession(context.Background(), owner.ID, login.ID, md.ID, ExternalSeed{StateSHA256: digest([]byte("old snapshot")), Markdown: &text}); ErrorCodeOf(err) != CodeConflict {
		t.Fatal("stale snapshot accepted", err)
	}
	var untouched store.Document
	db.First(&untouched, "id = ?", md.ID)
	if untouched.ContentEngine == nil || *untouched.ContentEngine != EngineYjs {
		t.Fatal("stale snapshot switched the engine")
	}
	var preserved store.DocumentCollabState
	db.First(&preserved, "document_id = ?", md.ID)
	if !bytes.Equal(preserved.YDocState, state.YDocState) {
		t.Fatal("legacy Markdown changed on rejected migration")
	}
}
