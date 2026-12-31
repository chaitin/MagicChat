package message

import (
	"context"
	"encoding/json"
	"testing"

	"app/internal/meetingprotocol"
	"app/internal/store"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

func TestPostgresMeetingCardUpdatesPartitionAndRegistryInPlace(t *testing.T) {
	db := openPartitionedMessageTestDB(t)
	fixture := insertMessageTestFixture(t, db)
	if err := db.Model(&store.Conversation{}).Where("id=?", fixture.conversation.ID).Update("kind", "group").Error; err != nil {
		t.Fatal(err)
	}
	service := NewService(Dependencies{DB: db})
	sessionID := uuid.NewString()
	cmd := IntegrationNotificationCommand{ClientID: "meet", ActorID: fixture.user.ID, ConversationID: fixture.conversation.ID, MessageID: uuid.NewString(), ClientMessageID: "meeting-card-test", MeetingSessionID: sessionID,
		Finalize: func(_ context.Context, raw json.RawMessage) (json.RawMessage, string, error) {
			var body struct {
				Description string `json:"description"`
			}
			if err := json.Unmarshal(raw, &body); err != nil {
				return nil, "", err
			}
			return raw, body.Description, nil
		}}
	write := func(purpose string, version int64) CreateResult {
		t.Helper()
		cmd.Body, _ = json.Marshal(map[string]any{"type": "card", "title": "视频会议", "description": purpose, "url": "/meetings/" + sessionID, "rtc": meetingprotocol.Reference{SessionID: sessionID, Purpose: purpose, Version: version, Kind: "meeting", MediaMode: "video"}})
		var result CreateResult
		if err := db.Transaction(func(tx *gorm.DB) error {
			var err error
			result, _, err = service.CreateIntegrationNotification(t.Context(), tx, cmd)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return result
	}
	started := write("meeting_started", 10)
	ended := write("session_ended", 20)
	if !started.Created || ended.Created || started.Message.ID != ended.Message.ID || ended.Change.Seq != 1 {
		t.Fatalf("unexpected card result: %+v %+v", started, ended)
	}
	var registry store.MessageRegistry
	if err := db.First(&registry, "id=?", cmd.MessageID).Error; err != nil {
		t.Fatal(err)
	}
	if registry.Seq != started.Message.Seq || registry.Summary != "session_ended" {
		t.Fatalf("registry not updated in place: %+v", registry)
	}
	stored, err := store.LoadMessageByRegistry(t.Context(), db, registry)
	if err != nil {
		t.Fatal(err)
	}
	if stored.Summary != "session_ended" || !stored.CreatedAt.Equal(started.Message.CreatedAt) || stored.ContentVersion != 2 || ended.Message.ContentVersion != 2 || ended.Change.Revision == nil || *ended.Change.Revision != 2 {
		t.Fatalf("partition not updated: %+v", stored)
	}
	if duplicate := write("session_ended", 20); duplicate.Created || duplicate.Change.Seq != 0 {
		t.Fatal("duplicate end changed the card")
	}
}
