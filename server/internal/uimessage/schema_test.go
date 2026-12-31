package uimessage

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func TestSharedClientFixtures(t *testing.T) {
	raw, err := os.ReadFile("../../../client/shared/fixtures/ui-messages.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixtures struct {
		Stored []json.RawMessage `json:"stored"`
	}
	if err = json.Unmarshal(raw, &fixtures); err != nil {
		t.Fatal(err)
	}
	for _, raw := range fixtures.Stored {
		body, err := ParseStored(raw)
		if err != nil {
			t.Fatal(err)
		}
		summary, err := body.Summary()
		if err != nil || summary == "" {
			t.Fatalf("summary %q: %v", summary, err)
		}
		static, err := body.StaticCopy()
		if err != nil {
			t.Fatal(err)
		}
		encoded, err := static.MarshalStored()
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(encoded), `"type":"choice"`) || strings.Contains(string(encoded), `"option_ids"`) {
			t.Fatal("forward retained a choice")
		}
	}
}
func TestStrictSendSchema(t *testing.T) {
	valid := `{"type":"ui","blocks":[{"type":"text","text":"保留 **文字**\n  缩进"},{"type":"row","items":[{"type":"button","title":"按钮","url":"https://example.com"},{"type":"link","title":"链接","url":"https://example.com"}]}]}`
	body, err := ParseSend(json.RawMessage(valid))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(body.Blocks[0].Text, "保留 **文字**\n  ") {
		t.Fatal("plain text changed")
	}
	for _, raw := range []string{
		`{"type":"ui","type":"ui","blocks":[{"type":"text","text":"a"}]}`,
		`{"type":"ui","version":1,"blocks":[{"type":"text","text":"a"}]}`,
		`{"type":"ui","blocks":[{"type":"text","text":"a","style":{}}]}`,
		`{"type":"ui","blocks":[{"type":"image","url":"https://example.com/a.png","alt":"a","align":"left"}]}`,
		`{"type":"ui","blocks":[{"type":"row","items":[{"type":"row","items":[]},{"type":"text","text":"a"}]}]}`,
		`{"type":"ui","blocks":[{"type":"text","text":"a","constructor":{}}]}`,
		`{"type":"ui","blocks":[{"type":"text","text":"\ud800"}]}`,
		`{"type":"ui","blocks":[{"type":"text","text":"x\u202ey"}]}`,
		`{"type":"ui","blocks":[{"type":"text","text":null}]}`,
		`{"type":"ui","blocks":[{"type":"markdown","text":"---"}]}`,
		`{"type":"ui","blocks":[{"type":"markdown","text":"![image](https://example.com/a.png)"}]}`,
		`{"type":"ui","blocks":[{"type":"markdown","text":"<script>run()</script>"}]}`,
		`{"type":"ui","blocks":[{"type":"markdown","text":"[link](javascript:alert)"}]}`,
		`{"type":"ui","blocks":[{"type":"markdown","text":"[link](https://user:pass@example.com)"}]}`,
		`{"type":"ui","blocks":[[]]}`,
	} {
		if _, err := ParseSend(json.RawMessage(raw)); err == nil {
			t.Errorf("accepted %s", raw)
		}
	}
}
func TestURLGrammar(t *testing.T) {
	for _, raw := range []string{"http://example.com", "/relative", "jiying://task/1", "https://user:password@example.com", "https://example.com\\evil", "https://example.com/%0aheader", "https:///example.com", "https://example.com:99999", "https://example.com/%zz"} {
		if ValidateURL(raw) == nil {
			t.Errorf("accepted %s", raw)
		}
	}
	for _, raw := range []string{"https://example.com/a?b=c#d", "https://xn--fsqu00a.xn--0zwm56d/", "https://[2606:4700:4700::1111]/"} {
		if err := ValidateURL(raw); err != nil {
			t.Errorf("rejected %s: %v", raw, err)
		}
	}
}
func TestSummaryFullTextAndLimits(t *testing.T) {
	body := Body{Type: "ui", Version: 1, Blocks: []Block{{Type: "text", Text: strings.Repeat("汉", 600) + "关键词"}, {Type: "button", Title: "打开", URL: "https://example.com/private?token=not-for-summary"}}}
	summary, err := body.Summary()
	if err != nil || len([]rune(summary)) != 500 {
		t.Fatalf("summary length %d %v", len([]rune(summary)), err)
	}
	text, err := body.PublicText(true)
	if err != nil || !strings.Contains(text, "关键词") || !strings.Contains(text, "https://example.com") {
		t.Fatalf("full projection %s: %v", text, err)
	}
	raw, _ := json.Marshal(Body{Type: "ui", Blocks: []Block{{Type: "text", Text: strings.Repeat("a", 5001)}}})
	if _, err := ParseSend(raw); err == nil {
		t.Fatal("accepted long text")
	}
	if _, err := ParseSend([]byte(`{"type":"ui","blocks":[{"type":"text","text":"\ud83d\ude00"}]}`)); err != nil {
		t.Fatal(err)
	}
}

func TestSharedMarkdownComplexity(t *testing.T) {
	raw, err := os.ReadFile("../../../client/shared/fixtures/ui-markdown-complexity.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name   string `json:"name"`
		Source string `json:"source"`
		Nodes  int    `json:"nodes"`
		Valid  bool   `json:"valid"`
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	for _, value := range cases {
		t.Run(value.Name, func(t *testing.T) {
			nodes := 0
			err := validateMarkdown(value.Source, "text", &nodes)
			if (err == nil) != value.Valid {
				t.Fatalf("nodes=%d, error=%v", nodes, err)
			}
			if value.Valid && nodes != value.Nodes {
				t.Fatalf("nodes=%d, want=%d", nodes, value.Nodes)
			}
			body := Body{Type: "ui", Blocks: []Block{{Type: "markdown", Text: value.Source}}}
			raw, _ := json.Marshal(body)
			_, err = ParseSend(raw)
			if (err == nil) != value.Valid {
				t.Fatalf("send: %v", err)
			}
			body.Version = Version
			raw, _ = json.Marshal(body)
			_, err = ParseStored(raw)
			if (err == nil) != value.Valid {
				t.Fatalf("stored: %v", err)
			}
		})
	}
	var nodes int
	for range 2 {
		if err := validateMarkdown(cases[0].Source, "text", &nodes); err != nil {
			t.Fatal(err)
		}
	}
	if err := validateMarkdown(cases[0].Source, "text", &nodes); err == nil {
		t.Fatal("per-message Markdown budget was reset")
	}
}

func TestStaticChoiceFormattingPreservesFullCharacterBudget(t *testing.T) {
	raw, err := os.ReadFile("../../../client/shared/fixtures/ui-static-choice-boundary.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct{ Source, Stored json.RawMessage }
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	body, err := ParseStored(fixture.Source)
	if err != nil {
		t.Fatal(err)
	}
	body.Version = 0
	send, _ := json.Marshal(body)
	if _, err := ParseSend(send); err != nil {
		t.Fatal(err)
	}
	static, err := body.StaticCopy()
	if err != nil {
		t.Fatal(err)
	}
	stored, err := static.MarshalStored()
	if err != nil {
		t.Fatal(err)
	}
	var want Body
	if err := json.Unmarshal(fixture.Stored, &want); err != nil {
		t.Fatal(err)
	}
	wantRaw, _ := json.Marshal(want)
	if string(stored) != string(wantRaw) {
		t.Fatal("static choice content or formatting changed")
	}
	if static.Choice() != nil {
		t.Fatal("static choice remains interactive")
	}
	body.Blocks[0].Text += "x"
	send, _ = json.Marshal(body)
	if _, err := ParseSend(send); err == nil {
		t.Fatal("sender used the server formatting reserve")
	}
	static.Blocks[0].Text += "x"
	if _, err := static.MarshalStored(); err == nil {
		t.Fatal("static reserve exceeded")
	}
}

func TestSharedURLEscapeRules(t *testing.T) {
	raw, err := os.ReadFile("../../../client/shared/fixtures/ui-url-escapes.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		URL   string `json:"url"`
		Valid bool   `json:"valid"`
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	for _, c := range cases {
		t.Run(c.URL, func(t *testing.T) {
			if got := ValidateURL(c.URL) == nil; got != c.Valid {
				t.Fatalf("ValidateURL = %v, want %v", got, c.Valid)
			}
			for _, kind := range []string{"link", "button", "markdown"} {
				block := map[string]any{"type": kind, "title": "入口", "url": c.URL}
				if kind == "markdown" {
					block = map[string]any{"type": kind, "text": "[入口](" + c.URL + ")"}
				}
				body := map[string]any{"type": "ui", "blocks": []any{block}}
				encoded, _ := json.Marshal(body)
				if _, err := ParseSend(encoded); (err == nil) != c.Valid {
					t.Fatalf("ParseSend %s: %v", kind, err)
				}
				body["version"] = 1
				encoded, _ = json.Marshal(body)
				if _, err := ParseStored(encoded); (err == nil) != c.Valid {
					t.Fatalf("ParseStored %s: %v", kind, err)
				}
			}
		})
	}
}

func TestChoiceLayoutAndSubmission(t *testing.T) {
	for _, selection := range []string{"single", "multiple"} {
		for _, layout := range []string{"", "row", "column"} {
			for _, mode := range []string{"", "confirm", "immediate"} {
				choice := map[string]any{"type": "choice", "title": "安排", "selection": selection, "options": []Option{{ID: "a", Label: "今天"}, {ID: "b", Label: "明天"}}}
				if layout != "" {
					choice["layout"] = layout
				}
				if mode != "" {
					choice["submit_mode"] = mode
				}
				raw, _ := json.Marshal(map[string]any{"type": "ui", "blocks": []any{choice}})
				body, err := ParseSend(raw)
				if selection == "multiple" && mode == "immediate" {
					if err == nil || !strings.Contains(err.Error(), "submit_mode") {
						t.Fatalf("invalid combination: %s %v", raw, err)
					}
					continue
				}
				if err != nil {
					t.Fatalf("%s: %v", raw, err)
				}
				stored, err := body.MarshalStored()
				if err != nil {
					t.Fatal(err)
				}
				parsed, err := ParseStored(stored)
				if err != nil || parsed.Blocks[0].Layout != layout || parsed.Blocks[0].SubmitMode != mode {
					t.Fatalf("lost choice parameters: %s %v", stored, err)
				}
				copy, err := parsed.StaticCopy()
				if err != nil {
					t.Fatal(err)
				}
				encoded, _ := copy.MarshalStored()
				if strings.Contains(string(encoded), "submit_mode") || strings.Contains(string(encoded), `"layout"`) {
					t.Fatalf("static copy retained controls: %s", encoded)
				}
			}
		}
	}
	for _, field := range []string{"layout", "submit_mode"} {
		for _, value := range []any{nil, "", "unknown", false, 1} {
			choice := map[string]any{"type": "choice", "title": "安排", "selection": "single", "options": []Option{{ID: "a", Label: "今天"}, {ID: "b", Label: "明天"}}, field: value}
			raw, _ := json.Marshal(map[string]any{"type": "ui", "blocks": []any{choice}})
			if _, err := ParseSend(raw); err == nil {
				t.Fatalf("accepted invalid %s: %s", field, raw)
			}
		}
	}
}

func TestChoiceOptionColors(t *testing.T) {
	for _, color := range []string{"", "green", "blue", "purple", "amber", "red", "neutral"} {
		for _, selection := range []string{"single", "multiple"} {
			raw, _ := json.Marshal(Body{Type: "ui", Blocks: []Block{{Type: "choice", Title: "安排", Selection: selection, Options: []Option{{ID: "a", Label: "今天", Color: color}, {ID: "b", Label: "明天"}}}}})
			body, err := ParseSend(raw)
			if err != nil {
				t.Fatal(err)
			}
			summary, _ := body.Summary()
			stored, err := body.MarshalStored()
			if err != nil {
				t.Fatal(err)
			}
			parsed, err := ParseStored(stored)
			if err != nil || parsed.Choice().Options[0].Color != color {
				t.Fatalf("lost option color: %s %v", stored, err)
			}
			body.Blocks[0].Options[0].Color = ""
			plainSummary, _ := body.Summary()
			if summary != plainSummary {
				t.Fatal("color changed summary")
			}
			copy, err := parsed.StaticCopy()
			if err != nil {
				t.Fatal(err)
			}
			encoded, _ := copy.MarshalStored()
			if strings.Contains(string(encoded), `"color"`) || strings.Contains(string(encoded), `"choice"`) {
				t.Fatalf("static copy retained option styling: %s", encoded)
			}
		}
	}
	for _, value := range []any{nil, "", "unknown", "#00ff00", 1, false, []string{"green"}, map[string]string{"color": "green"}} {
		choice := map[string]any{"type": "choice", "title": "安排", "selection": "single", "options": []any{map[string]any{"id": "a", "label": "今天", "color": value}, map[string]any{"id": "b", "label": "明天"}}}
		for _, stored := range []bool{false, true} {
			body := map[string]any{"type": "ui", "blocks": []any{map[string]any{"type": "row", "items": []any{map[string]any{"type": "text", "text": "安排"}, choice}}}}
			if stored {
				body["version"] = 1
			}
			raw, _ := json.Marshal(body)
			var err error
			if stored {
				_, err = ParseStored(raw)
			} else {
				_, err = ParseSend(raw)
			}
			if err == nil {
				t.Fatalf("accepted invalid option color: %s", raw)
			}
		}
	}
}
