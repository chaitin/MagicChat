package document

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"app/internal/config"
	"app/internal/store"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

func TestExternalBindingDoesNotLockMetadataDuringProviderIO(t *testing.T) {
	runExternalBindingMetadataTest(t, false)
}

func TestPostgresExternalBindingDoesNotLockMetadataDuringProviderIO(t *testing.T) {
	runExternalBindingMetadataTest(t, true)
}

func externalBindingFixture(t *testing.T, postgres bool) (*gorm.DB, store.User, store.UserSession, store.Project, *memoryOfficeStorage) {
	t.Helper()
	_, _, db, owner, login, project, blobs := officeFixture(t)
	if postgres {
		dsn := os.Getenv("POSTGRES_TEST_DSN")
		if dsn == "" {
			t.Skip("POSTGRES_TEST_DSN not configured")
		}
		base, err := store.OpenPostgres(dsn)
		if err != nil {
			t.Fatal(err)
		}
		baseSQL, _ := base.DB()
		t.Cleanup(func() { baseSQL.Close() })
		schema := "external_binding_" + strings.ReplaceAll(uuid.NewString(), "-", "")
		if err := base.Exec("CREATE SCHEMA " + schema).Error; err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { base.Exec("DROP SCHEMA " + schema + " CASCADE") })
		parsed, err := url.Parse(dsn)
		if err != nil {
			t.Fatal(err)
		}
		query := parsed.Query()
		query.Set("search_path", schema)
		parsed.RawQuery = query.Encode()
		db, err = store.OpenPostgres(parsed.String())
		if err != nil {
			t.Fatal(err)
		}
		sqlDB, _ := db.DB()
		t.Cleanup(func() { sqlDB.Close() })
		if err := store.RunPostgresMigrations(db, "../../../migrations"); err != nil {
			t.Fatal(err)
		}
		for _, value := range []any{&owner, &project, &login} {
			if err := db.Create(value).Error; err != nil {
				t.Fatal(err)
			}
		}
	}
	return db, owner, login, project, blobs
}

func runExternalBindingMetadataTest(t *testing.T, postgres bool) {
	t.Helper()
	db, owner, login, project, blobs := externalBindingFixture(t, postgres)
	entered, release := make(chan struct{}), make(chan struct{})
	var first, unblock sync.Once
	var uploads atomic.Int32
	var mu sync.Mutex
	name := ""
	remoteID := strings.Repeat("d", 32)
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "GET" {
			first.Do(func() { close(entered); <-release })
			mu.Lock()
			defer mu.Unlock()
			items := []map[string]string{}
			if name != "" {
				items = append(items, map[string]string{"id": remoteID, "name": name})
			}
			json.NewEncoder(w).Encode(items)
			return
		}
		var body struct {
			Name string `json:"name"`
		}
		json.NewDecoder(r.Body).Decode(&body)
		mu.Lock()
		name = body.Name
		mu.Unlock()
		uploads.Add(1)
		json.NewEncoder(w).Encode(map[string]string{"id": remoteID})
	}))
	defer remote.Close()
	defer unblock.Do(func() { close(release) })
	office := NewExternalDocumentService(db, config.MagicDocConfig{Enabled: true, ExternalURL: remote.URL}, blobs)
	service := NewService(Dependencies{DB: db, Provider: office})
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	doc, err := service.Create(ctx, CreateCommand{AccountID: owner.ID, SessionID: login.ID, ProjectID: project.ID, Kind: Field[string]{Present: true, Value: KindDocument}, DocumentType: Field[string]{Present: true, Value: "markdown"}, Title: Field[string]{Present: true, Value: "Before"}})
	if err != nil {
		t.Fatal(err)
	}
	finished := make(chan error, 1)
	go func() {
		_, err := office.ExternalSession(ctx, owner.ID, login.ID, doc.ID, ExternalSeed{})
		finished <- err
	}()
	select {
	case <-entered:
	case <-ctx.Done():
		t.Fatal("provider was not reached")
	}
	// This update must complete before releasing the remote request. A long
	// document/project row transaction would block it or return a SQLite lock.
	version := doc.MetadataVersion
	if _, err := service.Update(ctx, UpdateCommand{AccountID: owner.ID, DocumentID: doc.ID, ExpectedVersion: &version, Title: Field[string]{Present: true, Value: "After"}}); err != nil {
		t.Fatal("provider I/O blocked metadata", err)
	}
	waiting, stop := context.WithTimeout(ctx, 20*time.Millisecond)
	defer stop()
	if _, err := office.ExternalSession(waiting, owner.ID, login.ID, doc.ID, ExternalSeed{}); err == nil {
		t.Fatal("cancelled competing first-open did not stop")
	}
	unblock.Do(func() { close(release) })
	if err := <-finished; ErrorCodeOf(err) != CodeConflict {
		t.Fatal("changed metadata was committed with a stale snapshot", err)
	}
	var count int64
	db.Model(&store.DocumentExternalBinding{}).Where("document_id = ?", doc.ID).Count(&count)
	if count != 0 {
		t.Fatal("stale binding committed")
	}
	opened, err := office.ExternalSession(ctx, owner.ID, login.ID, doc.ID, ExternalSeed{})
	if err != nil || opened.RemoteKey != "md:"+remoteID {
		t.Fatal("retry failed", opened, err)
	}
	if uploads.Load() != 1 {
		t.Fatal("retry duplicated the remote file")
	}
	// A bound reopen is a read path, with no second upload.
	if _, err := office.ExternalSession(ctx, owner.ID, login.ID, doc.ID, ExternalSeed{}); err != nil {
		t.Fatal(err)
	}
	if uploads.Load() != 1 {
		t.Fatal("bound reopen contacted creation API")
	}
}
