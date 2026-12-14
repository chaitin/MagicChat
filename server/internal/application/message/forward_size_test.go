package message

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestForwardBundleBodyLimitAndUnicodeSummary(t *testing.T) {
	text := strings.Repeat("群", 5000)
	raw, err := json.Marshal(map[string]string{"type": "text", "content": text})
	if err != nil {
		t.Fatal(err)
	}
	sources := make([]preparedForwardSource, MaxForwardCount)
	for i := range sources {
		sources[i] = preparedForwardSource{Body: raw, Summary: text, Metrics: ForwardBodyMetrics{LeafCount: 1}}
	}
	cmd := normalizedForwardCommand{Mode: ForwardModeMerged}
	drafts, err := buildForwardMessageDrafts(cmd, sources)
	if err != nil {
		t.Fatal(err)
	}
	var bundle forwardBundleMessageBody
	if err := json.Unmarshal(drafts[0].Body, &bundle); err != nil {
		t.Fatal(err)
	}
	if len(bundle.Items) != MaxForwardCount || string(bundle.Items[0].Body) != string(raw) || bundle.Items[0].Summary != strings.Repeat("群", 100)+"…" {
		t.Fatal("正文或摘要不符合预期")
	}
	for i := range sources {
		sources[i].Body = json.RawMessage(`{"type":"chart","content":"` + strings.Repeat("x", 22000) + `"}`)
	}
	if _, err := buildForwardMessageDrafts(cmd, sources); err == nil {
		t.Fatal("oversized merged body accepted")
	}
	cmd.Mode = ForwardModeSeparate
	if drafts, err := buildForwardMessageDrafts(cmd, sources); err != nil || len(drafts) != MaxForwardCount {
		t.Fatalf("separate forwards should not share a body limit: %v", err)
	}
}
