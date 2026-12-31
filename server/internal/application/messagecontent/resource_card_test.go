package messagecontent

import (
	"context"
	"encoding/json"
	"testing"
)

func TestResourceMetadataSurvivesNormalizationAndForwarding(t *testing.T) {
	service := NewService(Dependencies{})
	for _, raw := range []string{
		`{"type":"card","title":"年度预算","description":"在线表格","url":"/documents/external/docs/budget","format":".XLSX","source":"native"}`,
		`{"type":"card","title":"视频会议","description":"视频会议已结束。","url":"/meetings/11111111-1111-4111-8111-111111111111","rtc":{"session_id":"11111111-1111-4111-8111-111111111111","purpose":"session_ended","version":2,"kind":"meeting","media_mode":"video","duration_seconds":125}}`,
	} {
		normalized, err := service.Normalize(context.Background(), json.RawMessage(raw))
		if err != nil {
			t.Fatal(err)
		}
		var expected map[string]any
		_ = json.Unmarshal(normalized, &expected)
		forwarded, _, _, err := service.SanitizeForwardBody(normalized, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		var actual map[string]any
		_ = json.Unmarshal(forwarded, &actual)
		if expected["format"] != nil {
			if actual["format"] != "xlsx" || actual["source"] != "native" {
				t.Fatalf("lost document metadata: %s", forwarded)
			}
		} else {
			if actual["type"] != "card" || actual["url"] != "/meetings/11111111-1111-4111-8111-111111111111" {
				t.Fatalf("meeting was not forwarded as a card: %s", forwarded)
			}
			reference, ok := actual["rtc"].(map[string]any)
			if !ok || reference["duration_seconds"] != float64(125) || reference["media_mode"] != "video" {
				t.Fatalf("lost meeting metadata: %s", forwarded)
			}
		}
	}
}
func TestInvalidResourceMetadataCannotEnterNormalMessages(t *testing.T) {
	service := NewService(Dependencies{})
	for _, raw := range []string{
		`{"type":"card","title":"预算","url":"/documents/external/docs/budget","format":"executable"}`,
		`{"type":"card","title":"预算","url":"/documents/external/docs/budget","format":"xlsx","source":"unexpected"}`,
		`{"type":"card","title":"会议","url":"/meetings/not-a-uuid","rtc":{"session_id":"not-a-uuid","purpose":"meeting_started","version":1}}`,
		`{"type":"card","title":"会议","url":"https://example.test","rtc":{"session_id":"11111111-1111-4111-8111-111111111111","purpose":"meeting_started","version":1}}`,
	} {
		if _, err := service.Normalize(context.Background(), json.RawMessage(raw)); err == nil {
			t.Fatalf("accepted invalid metadata: %s", raw)
		}
	}
}

func TestTextDoesNotCarryMeetingMetadata(t *testing.T) {
	service := NewService(Dependencies{})
	raw := json.RawMessage(`{"type":"text","content":"会议","rtc":{"session_id":"11111111-1111-4111-8111-111111111111","purpose":"meeting_started","version":1}}`)
	normalized, err := service.Normalize(t.Context(), raw)
	if err != nil {
		t.Fatal(err)
	}
	for _, body := range []json.RawMessage{raw, normalized} {
		forwarded, _, _, err := service.SanitizeForwardBody(body, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		var actual map[string]any
		if err := json.Unmarshal(forwarded, &actual); err != nil {
			t.Fatal(err)
		}
		if actual["type"] != "text" || actual["content"] != "会议" || actual["rtc"] != nil {
			t.Fatalf("text interpreted as a meeting: %s", forwarded)
		}
	}
}
