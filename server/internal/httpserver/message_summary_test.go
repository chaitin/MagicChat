package httpserver

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	messageapp "app/internal/application/message"
)

func TestRealtimeRevokedMessageRedactsSummary(t *testing.T) {
	now := time.Now()
	for _, revoked := range []*time.Time{nil, &now} {
		message := legacyMessageResponse(messageapp.Message{ID: "message", Summary: "private original summary", RevokedAt: revoked})
		data, err := json.Marshal(realtimeMessageUpdatedEvent(message))
		if err != nil {
			t.Fatal(err)
		}
		if got := strings.Contains(string(data), "private original summary"); got != (revoked == nil) {
			t.Fatalf("revoked=%v event=%s", revoked != nil, data)
		}
	}
}
