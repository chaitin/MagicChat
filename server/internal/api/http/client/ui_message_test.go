package client

import (
	messageapp "app/internal/application/message"
	"encoding/json"
	"strings"
	"testing"
)

func TestUIChoiceResponseContainsOnlyOwnAnswer(t *testing.T) {
	raw, err := json.Marshal(newMessageChoiceStateResponse(messageapp.ChoiceState{Private: true, MyOptionIDs: []string{"a"}, ResponseCount: 42, Options: []messageapp.ChoiceOptionState{{ID: "a", ResponseCount: 42}}}))
	if err != nil || string(raw) != `{"my_option_ids":["a"]}` {
		t.Fatalf("private projection %s: %v", raw, err)
	}
	raw, err = json.Marshal(newClientMessageResponse(messageapp.Message{Summary: "可读摘要", Body: json.RawMessage(`{"type":"future","version":2}`)}))
	if err != nil || !strings.Contains(string(raw), `"summary":"可读摘要"`) || !strings.Contains(string(raw), `"type":"future"`) {
		t.Fatalf("fallback projection %s: %v", raw, err)
	}
}
