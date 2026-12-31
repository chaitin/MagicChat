package document

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"time"

	"app/internal/store"
	"gorm.io/gorm"
)

func externalCreationFileName(documentID, fingerprint, ext string) string {
	return "mc-" + documentID + "-" + fingerprint + "." + ext
}

func isExternalCreationFile(name, documentID string) bool {
	base := "mc-" + documentID
	return strings.HasPrefix(name, base+".") || strings.HasPrefix(name, base+"-")
}

// First opens are serialized per document, not per project. PostgreSQL uses a
// connection-scoped advisory lock so provider I/O holds no row locks/transaction.
// The local lock also bounds local contenders and supports SQLite test fixtures.
var bindingLocks = struct {
	sync.Mutex
	entries map[string]*bindingLock
}{entries: make(map[string]*bindingLock)}

type bindingLock struct {
	gate chan struct{}
	refs int
}

func (s *ExternalDocumentService) withBindingLock(ctx context.Context, id string, work func(*gorm.DB) error) error {
	bindingLocks.Lock()
	entry := bindingLocks.entries[id]
	if entry == nil {
		entry = &bindingLock{gate: make(chan struct{}, 1)}
		bindingLocks.entries[id] = entry
	}
	entry.refs++
	bindingLocks.Unlock()
	defer func() {
		bindingLocks.Lock()
		entry.refs--
		if entry.refs == 0 {
			delete(bindingLocks.entries, id)
		}
		bindingLocks.Unlock()
	}()
	select {
	case entry.gate <- struct{}{}:
		defer func() { <-entry.gate }()
	case <-ctx.Done():
		return ctx.Err()
	}
	if s.db.Dialector.Name() != "postgres" {
		return work(s.db.WithContext(ctx))
	}
	return s.db.WithContext(ctx).Connection(func(db *gorm.DB) error {
		discard := func() {
			if connection, ok := db.Statement.ConnPool.(*sql.Conn); ok {
				_ = connection.Raw(func(any) error { return driver.ErrBadConn })
			}
		}
		if err := db.Exec("SELECT pg_advisory_lock(hashtextextended(?, 0))", "document-external:"+id).Error; err != nil {
			// Cancellation can race with the server acquiring the session lock.
			discard()
			return err
		}
		defer func() {
			cleanup, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			if err := db.WithContext(cleanup).Exec("SELECT pg_advisory_unlock(hashtextextended(?, 0))", "document-external:"+id).Error; err != nil {
				// Never return a possibly locked connection to the pool.
				discard()
			}
		}()
		return work(db)
	})
}

type externalSourceIdentity struct {
	snapshot string
	creation string
}

func externalSourceFingerprint(db *gorm.DB, doc store.Document) (externalSourceIdentity, error) {
	var identity externalSourceIdentity
	value := map[string]any{"engine": doc.ContentEngine, "epoch": doc.ContentEpoch, "version": doc.MetadataVersion, "original": doc.OriginalObjectKey, "format": doc.OriginalFileType, "markdown": doc.InitialMarkdown, "type": doc.DocumentType, "title": doc.Title}
	if doc.ContentEngine != nil && *doc.ContentEngine == EngineYjs {
		var state store.DocumentCollabState
		err := db.First(&state, "document_id = ?", doc.ID).Error
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return identity, err
		}
		value["state"] = digest(state.YDocState)
	}
	if doc.ContentEngine != nil && *doc.ContentEngine == EngineMagicDoc {
		var content store.DocumentOfficeContent
		if err := db.First(&content, "document_id = ?", doc.ID).Error; err != nil {
			return identity, err
		}
		value["revision"] = content.CurrentRevisionID
		value["session"] = content.CurrentSessionID
		if content.CurrentSessionID != nil {
			var room store.DocumentOfficeSession
			if err := db.First(&room, "id = ?", *content.CurrentSessionID).Error; err != nil {
				return identity, err
			}
			value["room_state"] = room.State
		}
	}
	data, err := json.Marshal(value)
	if err != nil {
		return identity, err
	}
	identity.snapshot = digest(data)
	// Metadata changes invalidate this open, but a retry may still recover the
	// same creation source. Retain source state/revision, format and epoch.
	delete(value, "version")
	delete(value, "title")
	data, err = json.Marshal(value)
	identity.creation = digest(data)
	return identity, err
}
