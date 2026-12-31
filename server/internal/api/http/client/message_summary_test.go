package client

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	messageapp "app/internal/application/message"
)

func TestRevokedMessageResponseRedactsSummary(t *testing.T) {
	now := time.Now()
	for _, revoked := range []*time.Time{nil, &now} {
		response := newClientMessageResponse(messageapp.Message{ID: "message", Summary: "private original summary", RevokedAt: revoked})
		data, err := json.Marshal(response)
		if err != nil {
			t.Fatal(err)
		}
		if got := strings.Contains(string(data), "private original summary"); got != (revoked == nil) {
			t.Fatalf("revoked=%v response=%s", revoked != nil, data)
		}
	}
}
