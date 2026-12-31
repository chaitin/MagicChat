package httpserver

import (
	"encoding/json"
	"errors"
	"fmt"
	"testing"
	"time"

	"app/internal/realtime"
	"app/internal/store"

	contracts "app/internal/meetingprotocol"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

func TestIntegrationMeetingCardsStayWithinDestinationConversation(t *testing.T) {
	_, db := newTestRouter(t)
	if err := db.AutoMigrate(&store.RTCIntegrationTarget{}); err != nil {
		t.Fatal(err)
	}
	pool := realtime.NewConnectionPool(realtime.Options{})
	users := make([]string, 7)
	connections := make([]*realtime.Connection, len(users))
	for i := range users {
		users[i] = uuid.NewString()
		if err := db.Create(&store.User{ID: users[i], Email: users[i] + "@test.invalid", Name: "RTC test", Status: "active"}).Error; err != nil {
			t.Fatal(err)
		}
		connections[i] = realtime.NewConnection(uuid.NewString(), users[i], 32, nil)
		pool.Register(connections[i])
		t.Cleanup(func() { pool.Unregister(connections[i]) })
	}
	sessionID := uuid.NewString()
	messages := make([]store.Message, 3)
	// The creator is common to two private conversations and a group; user 4
	// left the first private conversation but remains in the second destination.
	members := [][]int{{0, 1}, {0, 2, 4}, {0, 3}}
	expected := []map[string]bool{{}, {}, {}, {}, {}, {}, {}}
	now := time.Now().UTC()
	for i := range messages {
		conversationID := uuid.NewString()
		kind := "direct"
		if i == 2 {
			kind = "group"
		}
		if err := db.Create(&store.Conversation{ID: conversationID, Kind: kind, Status: "active", CreatedByUserID: users[0]}).Error; err != nil {
			t.Fatal(err)
		}
		for _, member := range members[i] {
			if err := db.Create(&store.ConversationMember{ConversationID: conversationID, MemberType: "user", MemberID: users[member], Role: "member"}).Error; err != nil {
				t.Fatal(err)
			}
			expected[member][conversationID] = true
		}
		if i == 0 {
			if err := db.Create(&store.ConversationMember{ConversationID: conversationID, MemberType: "user", MemberID: users[4], Role: "member", LeftAt: &now}).Error; err != nil {
				t.Fatal(err)
			}
			if err := db.Create(&store.ConversationMember{ConversationID: conversationID, MemberType: "app", MemberID: users[6], Role: "member"}).Error; err != nil {
				t.Fatal(err)
			}
		}
		if err := db.Create(&store.RTCIntegrationTarget{IntegrationID: "meeting", SessionID: sessionID, ConversationID: conversationID}).Error; err != nil {
			t.Fatal(err)
		}
		messages[i] = store.Message{ID: uuid.NewString(), ConversationID: conversationID, Seq: int64(i + 1), SenderType: "system", Body: json.RawMessage(fmt.Sprintf(`{"type":"text","content":"private card %d"}`, i)), CreatedAt: now}
		if err := db.Create(&messages[i]).Error; err != nil {
			t.Fatal(err)
		}
	}
	server := &Server{db: db, realtime: pool}
	for _, message := range messages {
		payload, _ := json.Marshal(map[string]string{"message_id": message.ID})
		server.notifyMeetingEvent(contracts.Event{ID: uuid.NewString(), IntegrationID: "meeting", SessionID: sessionID, Event: "rtc.message.intent", Version: 1, Payload: payload, CreatedAt: now})
	}
	for i, connection := range connections {
		cards, updates := map[string]bool{}, 0
	drain:
		for {
			select {
			case event := <-connection.Outgoing():
				switch event.Event {
				case realtime.EventMessageCreated:
					var payload messageCreatedEventPayload
					if err := json.Unmarshal(event.Payload, &payload); err != nil {
						t.Fatal(err)
					}
					if !expected[i][payload.Message.ConversationID] {
						t.Fatalf("user %d received another conversation's private message: %s", i, event.Payload)
					}
					if cards[payload.Message.ConversationID] {
						t.Fatalf("user %d received duplicate card", i)
					}
					cards[payload.Message.ConversationID] = true
					if !payload.NotificationMuted {
						t.Fatal("meeting card must not generate a second notification")
					}
				case "rtc.message.intent":
					updates++
				default:
					t.Fatalf("unexpected event: %s", event.Event)
				}
			default:
				break drain
			}
		}
		if len(cards) != len(expected[i]) {
			t.Fatalf("user %d received %d cards, want %d", i, len(cards), len(expected[i]))
		}
		wantUpdates := 3
		if i >= 5 {
			wantUpdates = 0
		}
		if updates != wantUpdates {
			t.Fatalf("user %d RTC invalidations=%d want %d", i, updates, wantUpdates)
		}
	}
	t.Run("recipient lookup failure does not fall back to all targets", func(t *testing.T) {
		lookupFailed := false
		const callback = "test:deny-card-recipient-lookup"
		if err := db.Callback().Query().Before("gorm:query").Register(callback, func(tx *gorm.DB) {
			if tx.Statement.Table == "conversation_members" {
				lookupFailed = true
				tx.AddError(errors.New("recipient lookup unavailable"))
			}
		}); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = db.Callback().Query().Remove(callback) })
		payload, _ := json.Marshal(map[string]string{"message_id": messages[0].ID})
		server.notifyMeetingEvent(contracts.Event{ID: uuid.NewString(), IntegrationID: "meeting", SessionID: sessionID, Event: "rtc.message.intent", Version: 2, Payload: payload, CreatedAt: now})
		if !lookupFailed {
			t.Fatal("destination member lookup was not performed")
		}
		for i, connection := range connections {
			for len(connection.Outgoing()) > 0 {
				event := <-connection.Outgoing()
				if event.Event == realtime.EventMessageCreated {
					t.Fatalf("user %d received a card after recipient lookup failed", i)
				}
			}
		}
	})
}
