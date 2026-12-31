package appclient

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestUIChoiceResponseContinuesFromRowWithoutAssumingStandaloneChoice(t *testing.T) {
	raw := json.RawMessage(`{"type":"ui","version":1,"blocks":[{"type":"text","text":"安排"},{"type":"row","items":[{"type":"text","text":"请选择"},{"type":"choice","title":"哪一天？","selection":"single","options":[{"id":"today","label":"今天"},{"id":"tomorrow","label":"明天"}]}]}]}`)
	content, labels, err := buildChoiceResponseAgentContent(raw, []string{"today"})
	if err != nil || len(labels) != 1 || labels[0] != "今天" || !strings.Contains(content, "哪一天？") {
		t.Fatalf("UI response %q %+v %v", content, labels, err)
	}
	if _, _, err := buildChoiceResponseAgentContent(json.RawMessage(strings.Replace(string(raw), `"version":1`, `"version":2`, 1)), []string{"today"}); err == nil {
		t.Fatal("accepted unknown UI version")
	}
}
