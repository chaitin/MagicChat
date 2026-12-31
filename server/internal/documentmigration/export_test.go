package documentmigration

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"strings"
	"testing"

	"app/internal/store"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

const instanceID = "10000000-0000-4000-8000-000000000001"
const ownerID = "10000000-0000-4000-8000-000000000002"
const creatorID = "10000000-0000-4000-8000-000000000003"
const projectID = "10000000-0000-4000-8000-000000000004"
const documentID = "10000000-0000-4000-8000-000000000005"

func database(t *testing.T) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(sqlite.Open("file:"+t.Name()+"?mode=memory&cache=shared"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, _ := db.DB()
	t.Cleanup(func() { sqlDB.Close() })
	statements := []string{
		`CREATE TABLE users(id text primary key,status text,password_hash text)`,
		`CREATE TABLE projects(id text primary key,name text,owner_user_id text,is_personal boolean,deleted_at datetime)`,
		`CREATE TABLE project_groups(project_id text,conversation_id text)`,
		`CREATE TABLE conversations(id text,kind text,status text)`,
		`CREATE TABLE documents(id text primary key,project_id text,parent_id text,kind text,title text,created_by_user_id text,document_type text,content_engine text,initial_markdown text,deleted_at datetime)`,
		`CREATE TABLE document_external_bindings(document_id text,service_url text,remote_key text)`,
		`CREATE TABLE document_collab_states(document_id text,ydoc_state blob,state_revision integer)`,
	}
	for _, s := range statements {
		if err := db.Exec(s).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Exec(`INSERT INTO users VALUES(?, 'active', 'SECRET_HASH'),(?, 'active', 'SECRET_HASH')`, ownerID, creatorID).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`INSERT INTO projects VALUES(?, '项目', ?, false, NULL)`, projectID, ownerID).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`INSERT INTO documents VALUES(?, ?, NULL,'document','正文',?,'markdown',NULL,'# 原文',NULL)`, documentID, projectID, creatorID).Error; err != nil {
		t.Fatal(err)
	}
	return db
}

func TestSnapshotPreservesSourceAndDetectsVersionChanges(t *testing.T) {
	db := database(t)
	if err := db.Exec(`INSERT INTO conversations VALUES('active-group','group','active'),('inactive-group','group','dissolved')`).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`INSERT INTO project_groups VALUES(?, 'active-group'),(?,'inactive-group')`, projectID, projectID).Error; err != nil {
		t.Fatal(err)
	}
	source, err := Snapshot(context.Background(), db, nil, instanceID, projectID)
	if err != nil {
		t.Fatal(err)
	}
	if len(source.Projects) != 1 || len(source.Projects[0].Groups) != 1 || source.Projects[0].Groups[0] != "active-group" {
		t.Fatalf("groups: %#v", source.Projects)
	}
	if len(source.Documents) != 1 || source.Documents[0].Markdown == nil || *source.Documents[0].Markdown != "# 原文" || source.Documents[0].Creator != creatorID {
		t.Fatal("source not retained")
	}
	before, _ := json.Marshal(source)
	if strings.Contains(string(before), "SECRET_HASH") {
		t.Fatal("credential leaked into source package")
	}
	db.Exec(`UPDATE documents SET initial_markdown='changed' WHERE id=?`, documentID)
	current, err := Snapshot(context.Background(), db, nil, instanceID, projectID)
	if err != nil {
		t.Fatal(err)
	}
	after, _ := json.Marshal(current)
	if string(before) == string(after) {
		t.Fatal("source mutation not detected")
	}
}

func TestRemoteBindingDoesNotExportStaleLocalContent(t *testing.T) {
	db := database(t)
	db.Exec(`INSERT INTO document_external_bindings VALUES(?, 'https://docs.invalid', 'md:remote')`, documentID)
	source, err := Snapshot(context.Background(), db, nil, instanceID, "")
	if err != nil {
		t.Fatal(err)
	}
	d := source.Documents[0]
	if d.Remote == nil || d.Markdown != nil || len(d.File) != 0 {
		t.Fatal("remote binding was treated as local source")
	}
}

func TestSnapshotGroupEvidenceFollowsSelectedProjects(t *testing.T) {
	for _, selection := range []string{projectID, ""} {
		t.Run("selection="+selection, func(t *testing.T) {
			db := database(t)
			for _, statement := range []string{
				`INSERT INTO conversations VALUES('related','group','active'),('unrelated','group','active')`,
				`INSERT INTO project_groups VALUES('` + projectID + `','related')`,
			} {
				if err := db.Exec(statement).Error; err != nil {
					t.Fatal(err)
				}
			}
			snapshot := func() string {
				t.Helper()
				source, err := Snapshot(context.Background(), db, nil, instanceID, selection)
				if err != nil {
					t.Fatal(err)
				}
				encoded, err := json.Marshal(source)
				if err != nil {
					t.Fatal(err)
				}
				return string(encoded)
			}
			before := snapshot()
			for _, statement := range []string{
				`INSERT INTO conversations VALUES('new-unrelated','group','active')`,
				`UPDATE conversations SET status='dissolved' WHERE id='unrelated'`,
				`DELETE FROM conversations WHERE id='unrelated'`,
			} {
				if err := db.Exec(statement).Error; err != nil {
					t.Fatal(err)
				}
				if got := snapshot(); got != before {
					t.Fatal("unrelated group changed source digest")
				}
			}
			if selection != "" {
				if err := db.Exec(`INSERT INTO project_groups VALUES('other-project','new-unrelated')`).Error; err != nil {
					t.Fatal(err)
				}
				if got := snapshot(); got != before {
					t.Fatal("unrelated project binding changed source digest")
				}
			}
			if err := db.Exec(`UPDATE conversations SET status='dissolved' WHERE id='related'`).Error; err != nil {
				t.Fatal(err)
			}
			if got := snapshot(); got == before {
				t.Fatal("related group status change was not detected")
			}
			if err := db.Exec(`UPDATE conversations SET status='active' WHERE id='related'`).Error; err != nil {
				t.Fatal(err)
			}
			if got := snapshot(); got != before {
				t.Fatal("restoring related group status changed source")
			}
			if err := db.Exec(`INSERT INTO project_groups VALUES(?, 'missing-group')`, projectID).Error; err != nil {
				t.Fatal(err)
			}
			missing := snapshot()
			if missing == before {
				t.Fatal("new related group binding was not detected")
			}
			if err := db.Exec(`INSERT INTO conversations VALUES('missing-group','group','active')`).Error; err != nil {
				t.Fatal(err)
			}
			if got := snapshot(); got == missing {
				t.Fatal("missing group becoming active was not detected")
			}
		})
	}
}

func TestMissingYjsAndInactiveIdentityBlockInsteadOfInventingBlankContent(t *testing.T) {
	db := database(t)
	db.Exec(`UPDATE documents SET content_engine='yjs'`)
	db.Exec(`UPDATE users SET status='disabled' WHERE id=?`, creatorID)
	source, err := Snapshot(context.Background(), db, nil, instanceID, "")
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(source.Documents[0].Blockers, ","); !strings.Contains(got, "missing_yjs_state") || !strings.Contains(got, "inactive_or_missing_identity") {
		t.Fatal(got)
	}
	if _, err := Snapshot(context.Background(), db, nil, "not-an-instance", ""); err == nil {
		t.Fatal("invalid identity accepted")
	}
}

func TestSnapshotProjectSelectionAndDeletedRows(t *testing.T) {
	db := database(t)
	other := "10000000-0000-4000-8000-000000000010"
	deleted := "10000000-0000-4000-8000-000000000011"
	for _, statement := range []string{
		`INSERT INTO projects VALUES('` + other + `','个人', '` + ownerID + `',true,NULL)`,
		`INSERT INTO projects VALUES('` + deleted + `','已删除', '` + ownerID + `',false,CURRENT_TIMESTAMP)`,
		`INSERT INTO documents VALUES('personal', '` + other + `',NULL,'document','空文档','` + ownerID + `','markdown',NULL,'',NULL)`,
		`INSERT INTO documents VALUES('deleted', '` + projectID + `',NULL,'document','已删除','` + creatorID + `','markdown',NULL,'不能迁移',CURRENT_TIMESTAMP)`,
	} {
		if err := db.Exec(statement).Error; err != nil {
			t.Fatal(err)
		}
	}
	source, err := Snapshot(context.Background(), db, nil, instanceID, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(source.Projects) != 2 || len(source.Documents) != 2 {
		t.Fatalf("deleted rows exported: %#v", source)
	}
	var found bool
	for _, d := range source.Documents {
		if d.ID == "personal" {
			found = d.Markdown != nil && *d.Markdown == "" && d.Creator == ownerID
		}
	}
	if !found {
		t.Fatal("empty personal document lost")
	}
	selected, err := Snapshot(context.Background(), db, nil, instanceID, other)
	if err != nil {
		t.Fatal(err)
	}
	if len(selected.Projects) != 1 || !selected.Projects[0].Personal || len(selected.Documents) != 1 || selected.Documents[0].ID != "personal" {
		t.Fatalf("project filter: %#v", selected)
	}
	if _, err := Snapshot(context.Background(), db, nil, instanceID, deleted); err == nil {
		t.Fatal("deleted project accepted")
	}
}

type privateSourceReader struct {
	data []byte
	err  error
	keys []string
}

func (r *privateSourceReader) GetPrivate(_ context.Context, key string) (io.ReadCloser, error) {
	r.keys = append(r.keys, key)
	if r.err != nil {
		return nil, r.err
	}
	return io.NopCloser(bytes.NewReader(r.data)), nil
}

func TestSnapshotOfficeAuthoritativeRevision(t *testing.T) {
	for _, scenario := range []string{"sealed", "open", "missing_revision", "bad_checksum", "missing_object", "missing_session"} {
		t.Run(scenario, func(t *testing.T) {
			db := database(t)
			if err := db.Exec(`ALTER TABLE documents ADD COLUMN file_type text`).Error; err != nil {
				t.Fatal(err)
			}
			if err := db.AutoMigrate(&store.DocumentOfficeContent{}, &store.DocumentOfficeRevision{}, &store.DocumentOfficeSession{}); err != nil {
				t.Fatal(err)
			}
			if err := db.Exec(`UPDATE documents SET content_engine='magicdoc', file_type='docx'`).Error; err != nil {
				t.Fatal(err)
			}
			session, revision := "session", "revision"
			if err := db.Create(&store.DocumentOfficeContent{DocumentID: documentID, CurrentRevisionID: revision, CurrentSessionID: &session}).Error; err != nil {
				t.Fatal(err)
			}
			state := "sealed"
			if scenario == "open" {
				state = "open"
			}
			if scenario != "missing_session" {
				if err := db.Create(&store.DocumentOfficeSession{ID: session, DocumentID: documentID, DocumentKey: "key", State: state}).Error; err != nil {
					t.Fatal(err)
				}
			}
			data := []byte("authoritative office bytes")
			checksum := sum(data)
			if scenario == "bad_checksum" {
				checksum = "invalid"
			}
			if scenario != "missing_revision" {
				if err := db.Create(&store.DocumentOfficeRevision{ID: revision, DocumentID: documentID, ObjectKey: "private/current", SHA256: checksum, SizeBytes: int64(len(data))}).Error; err != nil {
					t.Fatal(err)
				}
			}
			reader := &privateSourceReader{data: data}
			if scenario == "missing_object" {
				reader.err = errors.New("object missing")
			}
			source, err := Snapshot(context.Background(), db, reader, instanceID, "")
			if scenario != "sealed" && scenario != "open" {
				if err == nil {
					t.Fatal("invalid office source accepted")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			d := source.Documents[0]
			if !bytes.Equal(d.File, data) || d.Format != "docx" || d.Markdown != nil || len(reader.keys) != 1 || reader.keys[0] != "private/current" {
				t.Fatalf("wrong authoritative revision: %#v", d)
			}
			if scenario == "open" {
				if !strings.Contains(strings.Join(d.Blockers, ","), "office_session_not_sealed") {
					t.Fatal("open session not blocked")
				}
			} else if len(d.Blockers) != 0 {
				t.Fatal(d.Blockers)
			}
		})
	}
}

func TestSnapshotOriginalObjectAndMissingBytes(t *testing.T) {
	for _, scenario := range []string{"original", "missing", "no_storage"} {
		t.Run(scenario, func(t *testing.T) {
			db := database(t)
			for _, statement := range []string{
				`ALTER TABLE documents ADD COLUMN original_object_key text`,
				`ALTER TABLE documents ADD COLUMN original_file_type text`,
				`UPDATE documents SET document_type='document', original_object_key='private/original', original_file_type='docx', initial_markdown='stale preview'`,
			} {
				if err := db.Exec(statement).Error; err != nil {
					t.Fatal(err)
				}
			}
			reader := &privateSourceReader{data: []byte("original bytes")}
			if scenario == "missing" {
				reader.err = errors.New("object missing")
			}
			var blobs BlobReader = reader
			if scenario == "no_storage" {
				blobs = nil
			}
			source, err := Snapshot(context.Background(), db, blobs, instanceID, "")
			if scenario != "original" {
				if err == nil {
					t.Fatal("missing original bytes accepted")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			d := source.Documents[0]
			if !bytes.Equal(d.File, reader.data) || d.Format != "docx" || d.Markdown != nil {
				t.Fatalf("original source replaced by preview: %#v", d)
			}
		})
	}
}
