package document

import (
	"app/internal/config"
	"app/internal/store"
	"bytes"
	"context"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"io"
	"strings"
	"sync"
	"testing"
	"time"
)

type memoryOfficeStorage struct {
	mu   sync.Mutex
	data map[string][]byte
	fail bool
}

func (m *memoryOfficeStorage) PutPrivate(_ context.Context, key string, data []byte) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.fail {
		return io.ErrClosedPipe
	}
	m.data[key] = bytes.Clone(data)
	return nil
}
func (m *memoryOfficeStorage) GetPrivate(_ context.Context, key string) (io.ReadCloser, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	data, ok := m.data[key]
	if !ok {
		return nil, io.EOF
	}
	return io.NopCloser(bytes.NewReader(data)), nil
}
func officeFixture(t *testing.T) (*ExternalDocumentService, *Service, *gorm.DB, store.User, store.UserSession, store.Project, *memoryOfficeStorage) {
	t.Helper()
	db := openDocumentTestDB(t)
	if err := db.AutoMigrate(&store.UserSession{}, &store.DocumentOfficeContent{}, &store.DocumentOfficeRevision{}, &store.DocumentOfficeSession{}, &store.DocumentOfficeParticipant{}, &store.DocumentOfficeSaveRequest{}, &store.DocumentOfficeCallback{}, &store.DocumentOfficeIdempotency{}, &store.DocumentMigration{}); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	user := insertDocumentTestUser(t, db, "office@example.com", now)
	project := insertDocumentTestProject(t, db, user, "Office", now)
	login := store.UserSession{ID: uuid.NewString(), UserID: user.ID, TokenHash: strings.Repeat("a", 64), ExpiresAt: now.Add(time.Hour), CreatedAt: now, LastSeenAt: now}
	if err := db.Create(&login).Error; err != nil {
		t.Fatal(err)
	}
	blobs := &memoryOfficeStorage{data: map[string][]byte{}}
	office := NewExternalDocumentService(db, config.MagicDocConfig{Enabled: true, ExternalURL: "http://docs.example"}, blobs)
	return office, NewService(Dependencies{DB: db, Provider: office}), db, user, login, project, blobs
}
func createOffice(t *testing.T, service *Service, user store.User, login store.UserSession, project store.Project) Document {
	t.Helper()
	doc, err := service.Create(context.Background(), CreateCommand{AccountID: user.ID, SessionID: login.ID, IdempotencyKey: uuid.NewString(), ProjectID: project.ID, Kind: Field[string]{Present: true, Value: KindDocument}, Title: Field[string]{Present: true, Value: "测试文档"}})
	if err != nil {
		t.Fatal(err)
	}
	return doc
}
