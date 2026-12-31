package httpserver

import (
	"app/internal/application/rtcintegration"
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	messageapp "app/internal/application/message"

	"app/internal/realtime"
	"app/internal/store"

	contracts "app/internal/meetingprotocol"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

func TestIntegratedEventsReachIndependentReplicaCursors(t *testing.T) {
	_, db := newTestRouter(t)
	if err := db.AutoMigrate(&store.RTCIntegrationTarget{}, &store.RTCIntegrationInbox{}, &store.RTCIntegrationTerminal{}, &store.RTCIntegrationEvent{}, &store.RTCIntegrationInvitation{}, &store.RTCNotification{}); err != nil {
		t.Fatal(err)
	}
	userID, conversationID, sessionID := uuid.NewString(), uuid.NewString(), uuid.NewString()
	for _, row := range []any{
		&store.User{ID: userID, Email: userID + "@test.invalid", Name: "Host", Status: "active"},
		&store.Conversation{ID: conversationID, Kind: "group", Status: "active", PostingPolicy: "open", CreatedByUserID: userID},
		&store.ConversationMember{ConversationID: conversationID, MemberType: "user", MemberID: userID, Role: "owner"},
		&store.RTCIntegrationTarget{IntegrationID: "meet", SessionID: sessionID, ConversationID: conversationID, InviterID: userID, TargetType: "native", TargetID: conversationID},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	replicas := make([]*Server, 2)
	connections := make([]*realtime.Connection, 2)
	for i := range replicas {
		pool := realtime.NewConnectionPool(realtime.Options{})
		connections[i] = realtime.NewConnection(uuid.NewString(), userID, 32, nil)
		if i == 1 {
			connections[i].ProtocolVersion = realtime.ProtocolV2
		}
		pool.Register(connections[i])
		t.Cleanup(func() { pool.Unregister(connections[i]) })
		replicas[i] = &Server{db: db, realtime: pool}
	}
	now := time.Now().UTC()
	messageID := uuid.NewSHA1(uuid.NameSpaceOID, []byte("magicchat:rtc:"+sessionID+":meeting_started")).String()
	payload, _ := json.Marshal(map[string]any{"session": rtcintegration.Session{ID: sessionID, ConversationID: conversationID, Kind: "meeting", MediaMode: "audio", Status: "open", CreatedBy: userID, CreatedAt: now, Version: 1}, "conversation_id": conversationID, "notification": map[string]any{"actor_id": userID, "conversation_id": conversationID, "message_type": "card", "content": map[string]any{"type": "card", "title": "Meeting", "description": "Meeting started", "url": "/meetings/" + sessionID, "rtc": contracts.Reference{SessionID: sessionID, Purpose: "meeting_started", Version: 1}}}, "purpose": "meeting_started", "message_id": messageID})
	event := contracts.Event{Contract: contracts.NotificationVersion, ID: uuid.NewString(), IntegrationID: "meet", SessionID: sessionID, Event: "rtc.message.intent", Version: 1, Payload: payload, CreatedAt: now}
	receiver := rtcintegration.EventReceiver{DB: db, IntegrationID: "meet", WriteMessage: testEventNotificationWriter}
	for range 2 {
		if err := receiver.Receive(t.Context(), event); err != nil {
			t.Fatal(err)
		}
	}
	if len(connections[0].Outgoing()) != 0 || len(connections[1].Outgoing()) != 0 {
		t.Fatal("receiving instance delivered an ephemeral callback")
	}
	cursorA, err := replicas[0].dispatchMeetingEvents(t.Context(), 0)
	if err != nil || cursorA == 0 {
		t.Fatalf("replica A: %d %v", cursorA, err)
	}
	// A later commit may have an older source timestamp. Consumption is ordered
	// by the transaction's stream sequence, never the sender's clock/version.
	later := event
	later.ID, later.Event, later.CreatedAt = uuid.NewString(), "rtc.session.updated", now.Add(-time.Hour)
	if err := receiver.Receive(t.Context(), later); err != nil {
		t.Fatal(err)
	}
	cursorB, err := replicas[1].dispatchMeetingEvents(t.Context(), 0)
	if err != nil || cursorB <= cursorA {
		t.Fatalf("delayed replica B: %d %v", cursorB, err)
	}
	cursorA, err = replicas[0].dispatchMeetingEvents(t.Context(), cursorA)
	if err != nil || cursorA != cursorB {
		t.Fatalf("replica A missed later commit: %d %v", cursorA, err)
	}
	for i, connection := range connections {
		messages, updates := 0, 0
		for len(connection.Outgoing()) > 0 {
			event := <-connection.Outgoing()
			if event.Event == realtime.EventMessageCreated {
				messages++
				var data messageCreatedEventPayload
				if err := json.Unmarshal(event.Payload, &data); err != nil || data.Message.ID != messageID || data.Message.ConversationID != conversationID {
					t.Fatal("incorrect destination message", err)
				}
			} else {
				updates++
			}
		}
		if messages != 1 || updates != 2 {
			t.Fatalf("replica %d got messages=%d updates=%d", i, messages, updates)
		}
		if _, err := replicas[i].dispatchMeetingEvents(t.Context(), cursorB); err != nil {
			t.Fatal(err)
		}
		if len(connection.Outgoing()) != 0 {
			t.Fatal("cursor replay duplicated delivery")
		}
	}
	// An end transition keeps the message identity and publishes an update on
	// every replica, including the durable conversation stream used by SDKs.
	var endedPayload map[string]any
	if err := json.Unmarshal(payload, &endedPayload); err != nil {
		t.Fatal(err)
	}
	endedPayload["purpose"] = "session_ended"
	endedSession := endedPayload["session"].(map[string]any)
	endedSession["status"], endedSession["version"] = "ended", 2
	card := endedPayload["notification"].(map[string]any)["content"].(map[string]any)
	card["description"] = "Meeting ended"
	reference := card["rtc"].(map[string]any)
	reference["purpose"], reference["version"], reference["duration_seconds"] = "session_ended", 2, 125
	ended := event
	ended.ID, ended.Version = uuid.NewString(), 2
	ended.Payload, _ = json.Marshal(endedPayload)
	if err := receiver.Receive(t.Context(), ended); err != nil {
		t.Fatal(err)
	}
	previousCursor := cursorB
	for i, replica := range replicas {
		next, err := replica.dispatchMeetingEvents(t.Context(), previousCursor)
		if err != nil || next <= previousCursor {
			t.Fatal("card update not dispatched", next, err)
		}
		cursorB = next
		updates := 0
		for len(connections[i].Outgoing()) > 0 {
			envelope := <-connections[i].Outgoing()
			if envelope.Event == realtime.EventMessageCreated {
				t.Fatal("end sent a second message.created")
			}
			if envelope.Event != realtime.EventMessageUpdated {
				continue
			}
			updates++
			if i == 1 {
				var change struct {
					MessageID  string `json:"message_id"`
					MessageSeq int64  `json:"message_seq"`
				}
				if err := json.Unmarshal(envelope.Payload, &change); err != nil {
					t.Fatal(err)
				}
				if envelope.Stream != "conversation_event" || envelope.Seq != 1 || change.MessageID != messageID || change.MessageSeq != 1 {
					t.Fatalf("incorrect SDK update: %+v", envelope)
				}
			} else {
				var update createMessageResponse
				if err := json.Unmarshal(envelope.Payload, &update); err != nil {
					t.Fatal(err)
				}
				var updatedCard struct {
					RTC contracts.Reference `json:"rtc"`
				}
				if err := json.Unmarshal(update.Message.Body, &updatedCard); err != nil {
					t.Fatal(err)
				}
				if update.Message.ID != messageID || update.Message.Seq != 1 || updatedCard.RTC.Purpose != "session_ended" {
					t.Fatalf("incorrect full card update: %+v", update)
				}
			}
		}
		if updates != 1 {
			t.Fatalf("replica %d got %d card updates", i, updates)
		}
	}
	// Failed member resolution leaves this replica's cursor behind for retry.
	if err := db.Callback().Query().Before("gorm:query").Register("test:stream-recipients", func(tx *gorm.DB) {
		if tx.Statement.Table == "conversation_members" {
			tx.AddError(errors.New("query unavailable"))
		}
	}); err != nil {
		t.Fatal(err)
	}
	failedCursor, err := replicas[0].dispatchMeetingEvents(t.Context(), 0)
	if err == nil || failedCursor != 0 {
		t.Fatal("failed broadcast advanced cursor", failedCursor, err)
	}
	if err := db.Callback().Query().Remove("test:stream-recipients"); err != nil {
		t.Fatal(err)
	}
	if cursor, err := replicas[0].dispatchMeetingEvents(t.Context(), failedCursor); err != nil || cursor != cursorB {
		t.Fatal("broadcast did not recover", cursor, err)
	}
	var count int64
	if err := db.Model(&store.RTCIntegrationEvent{}).Count(&count).Error; err != nil || count != 3 {
		t.Fatalf("retry created stream duplicates: %d %v", count, err)
	}
}

func testEventNotificationWriter(ctx context.Context, tx *gorm.DB, cmd messageapp.IntegrationNotificationCommand) (messageapp.CreateResult, func(), error) {
	cmd.Finalize = func(_ context.Context, body json.RawMessage) (json.RawMessage, string, error) {
		return body, "meeting", nil
	}
	return messageapp.NewService(messageapp.Dependencies{DB: tx}).CreateIntegrationNotification(ctx, tx, cmd)
}
