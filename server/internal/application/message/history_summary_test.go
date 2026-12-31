package message

import (
	"encoding/json"
	"testing"
	"time"

	"app/internal/store"
)

func TestNewRevokedMessageDropsPublicBodyAndSummary(t *testing.T) {
	now := time.Now()
	original := store.Message{ID: "message", Body: json.RawMessage(`{"type":"ui","version":1,"blocks":[{"type":"text","text":"private original"}]}`), Summary: "private original"}
	active := newMessage(original)
	if active.Summary != original.Summary || len(active.Body) == 0 {
		t.Fatal("active content lost")
	}
	original.RevokedAt = &now
	revoked := newMessage(original)
	if revoked.Summary != "" || len(revoked.Body) != 0 || revoked.Choice != nil {
		t.Fatalf("revoked content exposed: %+v", revoked)
	}
}
