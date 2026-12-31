package httpserver

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"app/internal/store"
	"app/internal/uimessage"
	"github.com/google/uuid"
)

func TestUIForwardPreservesBoundaryContentAndAttribution(t *testing.T) {
	for _, boundary := range []string{"components", "characters", "choice-single", "choice-multiple", "choice-row"} {
		for _, mode := range []string{forwardMessageModeSeparate, forwardMessageModeMerged} {
			t.Run(boundary+"/"+mode, func(t *testing.T) {
				server, db := newTestRouter(t)
				defer server.Close()
				now := time.Now().UTC()
				user := insertTestUser(t, db, "boundary@example.test", "Recipient", store.UserStatusActive, now)
				app := insertTestApp(t, db, store.App{Name: "Original app", Enabled: true})
				source := insertTestConversation(t, db, testConversationInput{createdByUserID: user.ID, kind: store.ConversationKindGroup, memberIDs: []string{user.ID}, lastMessageSeq: 1, now: now})
				target := insertTestConversation(t, db, testConversationInput{createdByUserID: user.ID, kind: store.ConversationKindGroup, memberIDs: []string{user.ID}, now: now})
				body := uimessage.Body{Type: "ui", Version: 1}
				if boundary == "components" {
					for i := 0; i < 20; i++ {
						body.Blocks = append(body.Blocks, uimessage.Block{Type: "text", Text: "原文"})
					}
				} else if boundary == "characters" {
					body.Blocks = []uimessage.Block{{Type: "text", Text: strings.Repeat("原", 4000)}, {Type: "text", Text: strings.Repeat("文", 4000)}}
				} else {
					choice := uimessage.Block{Type: "choice", Title: strings.Repeat("题", 200), Selection: "single"}
					if boundary == "choice-multiple" {
						choice.Selection = "multiple"
					}
					for i := 0; i < 20; i++ {
						choice.Options = append(choice.Options, uimessage.Option{ID: fmt.Sprintf("option%d", i), Label: strings.Repeat("项", 200)})
					}
					body.Blocks = []uimessage.Block{{Type: "text", Text: strings.Repeat("文", 3800)}, choice}
					if boundary == "choice-row" {
						body.Blocks = []uimessage.Block{{Type: "row", Items: body.Blocks}}
					}
				}
				raw, err := body.MarshalStored()
				if err != nil {
					t.Fatal(err)
				}
				summary, _ := body.Summary()
				message := store.Message{ID: uuid.NewString(), ConversationID: source.ID, Seq: 1, SenderID: &app.ID, SenderType: store.MessageSenderTypeApp, Body: raw, Summary: summary, CreatedAt: now, UpdatedAt: now}
				if err := db.Create(&message).Error; err != nil {
					t.Fatal(err)
				}
				messageIDs := []string{message.ID}
				if mode == forwardMessageModeMerged {
					extra := insertForwardTestMessage(t, db, source.ID, user.ID, 2, map[string]string{"type": "text", "content": "另一条消息"}, "另一条消息", now.Add(time.Second))
					messageIDs = append(messageIDs, extra.ID)
					if err := db.Model(&store.Conversation{}).Where("id=?", source.ID).Update("last_message_seq", 2).Error; err != nil {
						t.Fatal(err)
					}
				}
				response, data := postJSON(t, server, "/api/client/conversations/"+source.ID+"/messages/forward", map[string]any{"client_forward_id": uuid.NewString(), "message_ids": messageIDs, "mode": mode, "target_conversation_ids": []string{target.ID}}, loginAsUser(t, server, user.Email))
				if response.StatusCode != http.StatusOK {
					t.Fatalf("status=%d body=%v", response.StatusCode, data)
				}
				result := requireSuccess(t, data)
				if result["sent_count"] != float64(1) || result["failed_count"] != float64(0) {
					t.Fatalf("forward failed: %v", result)
				}
				var copy store.Message
				if err := db.Where("conversation_id=?", target.ID).First(&copy).Error; err != nil {
					t.Fatal(err)
				}
				var envelope forwardBundleMessageBody
				if err := json.Unmarshal(copy.Body, &envelope); err != nil {
					t.Fatal(err)
				}
				if envelope.Type != "forward_bundle" || len(envelope.Items) != len(messageIDs) || envelope.Items[0].SenderName != app.Name || envelope.Items[0].SenderType != "app" {
					t.Fatalf("attribution missing: %+v", envelope)
				}
				preserved, err := uimessage.ParseStored(envelope.Items[0].Body)
				if err != nil {
					t.Fatal(err)
				}
				content, _ := json.Marshal(preserved)
				static, err := body.StaticCopy()
				if err != nil {
					t.Fatal(err)
				}
				original, _ := json.Marshal(static)
				if string(content) != string(original) {
					t.Fatal("forward truncated or changed UI content")
				}
				if preserved.Choice() != nil {
					t.Fatal("forward retained interactive choice")
				}
			})
		}
	}
}
