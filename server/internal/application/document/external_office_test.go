package document

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"strings"
	"sync"
	"testing"

	"app/internal/config"
	"app/internal/store"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

func TestExternalOfficeUploadStopsWhenReconciliationLookupFails(t *testing.T) {
	for _, response := range []struct {
		name   string
		status int
		body   string
	}{
		{"unavailable", 503, "unavailable"},
		{"redirect", 302, ""},
		{"invalid JSON", 200, "["},
		{"wrong shape", 200, `{}`},
		{"null", 200, `null`},
		{"missing title", 200, `[{}]`},
		{"invalid title", 200, `[{"title":42}]`},
	} {
		t.Run(response.name, func(t *testing.T) {
			uploads := 0
			remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/example/files/" {
					w.WriteHeader(response.status)
					io.WriteString(w, response.body)
					return
				}
				uploads++
				io.WriteString(w, `{"filename":"copy.xlsx"}`)
			}))
			defer remote.Close()
			office := NewExternalDocumentService(nil, config.MagicDocConfig{Enabled: true, ExternalURL: remote.URL}, nil)
			key, err := office.uploadRemote(context.Background(), "original.xlsx", []byte("seed"), "")
			if ErrorCodeOf(err) != CodeServiceUnavailable || key != "" || uploads != 0 {
				t.Fatalf("failed lookup created a copy: key=%q uploads=%d err=%v", key, uploads, err)
			}
		})
	}
}

func TestExternalOfficeReconcilesOriginalAfterLocalBindingFailure(t *testing.T) {
	_, _, db, owner, login, project, blobs := officeFixture(t)
	var mu sync.Mutex
	files := map[string][]byte{}
	uploads := 0
	lookupStatus := 200
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		switch r.URL.Path {
		case "/example/files/":
			if lookupStatus != 200 {
				w.WriteHeader(lookupStatus)
				return
			}
			listing := []map[string]string{}
			for name := range files {
				listing = append(listing, map[string]string{"title": name})
			}
			json.NewEncoder(w).Encode(listing)
		case "/example/upload":
			file, header, err := r.FormFile("uploadedFile")
			if err != nil {
				w.WriteHeader(400)
				return
			}
			defer file.Close()
			files[header.Filename], _ = io.ReadAll(file)
			uploads++
			json.NewEncoder(w).Encode(map[string]string{"filename": header.Filename})
		case "/example/editor":
			fmt.Fprintf(w, `config = {"editorConfig":{"embedded":{"saveUrl":"http://localhost/example/download?fileName=%s"}}};`, r.URL.Query().Get("fileName"))
		case "/example/download":
			w.Write(files[r.URL.Query().Get("fileName")])
		default:
			w.WriteHeader(404)
		}
	}))
	defer remote.Close()
	office := NewExternalDocumentService(db, config.MagicDocConfig{Enabled: true, ExternalURL: remote.URL}, blobs)
	service := NewService(Dependencies{DB: db, Provider: office})
	ctx := context.Background()
	doc, err := service.Create(ctx, CreateCommand{AccountID: owner.ID, SessionID: login.ID, ProjectID: project.ID, IdempotencyKey: uuid.NewString(), Kind: Field[string]{Present: true, Value: KindDocument}, DocumentType: Field[string]{Present: true, Value: "spreadsheet"}, Title: Field[string]{Present: true, Value: "Reconcile"}})
	if err != nil {
		t.Fatal(err)
	}
	const callback = "test:fail-external-binding"
	if err := db.Callback().Create().Before("gorm:create").Register(callback, func(tx *gorm.DB) {
		if tx.Statement.Table == "document_external_bindings" {
			tx.AddError(errors.New("local transaction failed after upload"))
		}
	}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Callback().Create().Remove(callback) })
	if _, err := office.ExternalSession(ctx, owner.ID, login.ID, doc.ID, ExternalSeed{}); err == nil {
		t.Fatal("local binding failure was not propagated")
	}
	db.Callback().Create().Remove(callback)
	mu.Lock()
	key := ""
	for name := range files {
		key = name
	}
	if uploads != 1 || len(files[key]) == 0 {
		t.Fatal("initial remote upload missing")
	}
	files[key] = []byte("remote edits made after the failed local transaction")
	lookupStatus = 503
	mu.Unlock()
	if _, err := office.ExternalSession(ctx, owner.ID, login.ID, doc.ID, ExternalSeed{}); ErrorCodeOf(err) != CodeServiceUnavailable {
		t.Fatal("failed reconciliation was ignored", err)
	}
	var bindings int64
	db.Model(&store.DocumentExternalBinding{}).Where("document_id = ?", doc.ID).Count(&bindings)
	if bindings != 0 {
		t.Fatal("failed lookup persisted a binding")
	}
	mu.Lock()
	lookupStatus = 200
	mu.Unlock()
	session, err := office.ExternalSession(ctx, owner.ID, login.ID, doc.ID, ExternalSeed{})
	if err != nil || session.RemoteKey != key {
		t.Fatal("original remote file not recovered", session, err)
	}
	data, _, err := office.ExternalDownload(ctx, owner.ID, doc.ID)
	if err != nil || string(data) != "remote edits made after the failed local transaction" {
		t.Fatal("remote edits were abandoned", string(data), err)
	}
	mu.Lock()
	defer mu.Unlock()
	if uploads != 1 || len(files) != 1 {
		t.Fatal("reconciliation uploaded another copy", uploads, len(files))
	}
}

func TestExternalOfficeBackendAndBrowserUseSharedGateway(t *testing.T) {
	var mu sync.Mutex
	files := map[string]bool{}
	directOfficeCalls := 0
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if !strings.HasPrefix(r.URL.Path, "/example/") {
			io.WriteString(w, `[]`)
			return
		}
		if r.Header.Get("X-Test-Fixed-Gateway") != "yes" {
			directOfficeCalls++
			w.WriteHeader(404)
			return
		}
		if r.Header.Get("X-Forwarded-For") != "" || r.Header.Get("X-Real-IP") != "" || r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
			t.Error("gateway forwarded per-client identity")
		}
		switch r.URL.Path {
		case "/example/files/":
			listing := []map[string]string{}
			for key := range files {
				listing = append(listing, map[string]string{"title": key})
			}
			json.NewEncoder(w).Encode(listing)
		case "/example/upload":
			file, header, err := r.FormFile("uploadedFile")
			if err != nil {
				w.WriteHeader(400)
				return
			}
			file.Close()
			files[header.Filename] = true
			json.NewEncoder(w).Encode(map[string]string{"filename": header.Filename})
		case "/example/editor", "/example/download":
			if !files[r.URL.Query().Get("fileName")] {
				w.WriteHeader(404)
				return
			}
			io.WriteString(w, "shared Office file")
		}
	}))
	defer provider.Close()
	upstream, _ := url.Parse(provider.URL)
	proxy := &httputil.ReverseProxy{Rewrite: func(r *httputil.ProxyRequest) {
		r.SetURL(upstream)
		for _, key := range []string{"X-Forwarded-For", "X-Real-IP", "Authorization", "Cookie"} {
			r.Out.Header.Del(key)
		}
		r.Out.Header.Set("X-Test-Fixed-Gateway", "yes")
	}}
	gateway := httptest.NewServer(proxy)
	defer gateway.Close()
	office := NewExternalDocumentService(nil, config.MagicDocConfig{Enabled: true, ExternalURL: gateway.URL}, nil)
	ctx := context.Background()
	key, err := office.uploadRemote(ctx, "shared.xlsx", []byte("source"), "")
	if err != nil {
		t.Fatal(err)
	}
	for _, resource := range []string{"/example/editor?fileName=" + key, "/example/download?fileName=" + key} {
		if data, err := office.remote(ctx, "GET", resource, "", nil); err != nil || string(data) != "shared Office file" {
			t.Fatal("backend missed the gateway workspace", err)
		}
		request, _ := http.NewRequest("GET", gateway.URL+resource, nil)
		request.Header.Set("X-Forwarded-For", "198.51.100.8")
		request.Header.Set("X-Real-IP", "198.51.100.8")
		request.Header.Set("Cookie", "browser=untrusted")
		response, err := http.DefaultClient.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		data, _ := io.ReadAll(response.Body)
		response.Body.Close()
		if response.StatusCode != 200 || string(data) != "shared Office file" {
			t.Fatal("browser missed the backend upload", response.StatusCode)
		}
	}
	if _, err := office.remote(ctx, "GET", "/studio/api/markdown/", "", nil); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	if directOfficeCalls != 0 || !files[key] {
		t.Fatal("Office bypassed fixed-source gateway", directOfficeCalls)
	}
}
