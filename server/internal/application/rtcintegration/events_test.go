package rtcintegration

import (
	messageapp "app/internal/application/message"

	"app/internal/store"
	"context"
	"encoding/json"
	"fmt"
	"reflect"
	"testing"
	"time"

	contracts "app/internal/meetingprotocol"

	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func eventDB(t *testing.T) *gorm.DB {
	db, err := gorm.Open(sqlite.Open("file:"+uuid.NewString()+"?mode=memory&cache=shared"), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&store.RTCIntegrationInbox{}, &store.RTCIntegrationEvent{}, &store.RTCIntegrationInvitation{}, &store.RTCIntegrationTerminal{}, &store.RTCIntegrationTarget{}, &store.RTCNotification{}, &store.Conversation{}, &store.ConversationMember{}, &store.User{}, &store.Message{}, &store.ConversationEvent{}); err != nil {
		t.Fatal(err)
	}
	pool, _ := db.DB()
	pool.SetMaxOpenConns(1)
	t.Cleanup(func() { pool.Close() })
	return db
}
func invitationEvent(session, id, user, inviter, status, event string, version int64) contracts.Event {
	now := time.Now().UTC()
	payload, _ := json.Marshal(map[string]any{"session": Session{ID: session, Status: "open", Version: version}, "invitation": Invitation{ID: id, SessionID: session, UserID: user, InviterID: inviter, Status: status, ExpiresAt: now.Add(time.Minute)}, "invitation_version": version, "call_uuid": id})
	return contracts.Event{Contract: contracts.NotificationVersion, ID: uuid.NewSHA1(uuid.NameSpaceOID, []byte(id+":"+event)).String(), IntegrationID: "meet", SessionID: session, Event: event, Version: version, CreatedAt: now, Payload: payload}
}
func TestInvitationPreservesCallKindForPush(t *testing.T) {
	db := eventDB(t)
	receiver := EventReceiver{DB: db, IntegrationID: "meet", WriteMessage: testNotificationWriter}
	for _, kind := range []string{"call", "meeting", ""} {
		event := invitationEvent(uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString(), "pending", "rtc.invitation.created", 1)
		var payload map[string]any
		if err := json.Unmarshal(event.Payload, &payload); err != nil {
			t.Fatal(err)
		}
		payload["session"].(map[string]any)["kind"] = kind
		event.Payload, _ = json.Marshal(payload)
		if err := receiver.Receive(t.Context(), event); err != nil {
			t.Fatal(err)
		}
		var n store.RTCNotification
		if err := db.First(&n, "id=?", event.ID).Error; err != nil || n.IsCall != (kind == "call") {
			t.Fatalf("kind=%q isCall=%v err=%v", kind, n.IsCall, err)
		}
	}
}

func TestCancelBeforeCreatePersistsTerminal(t *testing.T) {
	db := eventDB(t)
	receiver := EventReceiver{DB: db, IntegrationID: "meet", WriteMessage: testNotificationWriter}
	ctx := context.Background()
	session, id, user, inviter := uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
	cancel := invitationEvent(session, id, user, inviter, "cancelled", "rtc.invitation.cancelled", 3)
	create := invitationEvent(session, id, user, inviter, "pending", "rtc.invitation.created", 2)
	for _, event := range []contracts.Event{cancel, create, create, cancel} {
		if err := receiver.Receive(ctx, event); err != nil {
			t.Fatal(err)
		}
	}
	var count int64
	db.Model(&store.RTCNotification{}).Count(&count)
	if count != 0 {
		t.Fatalf("late create rang after terminal: %d", count)
	}
	var row store.RTCIntegrationInvitation
	db.First(&row, "invitation_id=?", id)
	if row.Status != "cancelled" {
		t.Fatal("terminal invitation revived")
	}
}
func TestMeetingEndBeforeInvitationAndIndependentInvites(t *testing.T) {
	db := eventDB(t)
	r := EventReceiver{DB: db, IntegrationID: "meet", WriteMessage: testNotificationWriter}
	ctx := context.Background()
	session := uuid.NewString()
	data, _ := json.Marshal(map[string]any{"session": Session{ID: session, Version: 5, Status: "ended"}})
	end := contracts.Event{Contract: contracts.NotificationVersion, ID: uuid.NewString(), IntegrationID: "meet", SessionID: session, Event: "rtc.session.ended", Version: 5, CreatedAt: time.Now().UTC(), Payload: data}
	if err := r.Receive(ctx, end); err != nil {
		t.Fatal(err)
	}
	late := invitationEvent(session, uuid.NewString(), uuid.NewString(), uuid.NewString(), "pending", "rtc.invitation.created", 2)
	if err := r.Receive(ctx, late); err != nil {
		t.Fatal(err)
	}
	other := invitationEvent(uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString(), "pending", "rtc.invitation.created", 1)
	if err := r.Receive(ctx, other); err != nil {
		t.Fatal(err)
	}
	var count int64
	db.Model(&store.RTCNotification{}).Where("event='rtc.invitation.created'").Count(&count)
	if count != 1 {
		t.Fatalf("late end or unrelated version dropped valid invite: %d", count)
	}
}
func TestInboxAndMessageIntentAreAtomicAndIdempotent(t *testing.T) {
	db := eventDB(t)
	r := EventReceiver{DB: db, IntegrationID: "meet", WriteMessage: testNotificationWriter}
	ctx := context.Background()
	session, conversation, creator := uuid.NewString(), uuid.NewString(), uuid.NewString()
	now := time.Now().UTC()
	for _, row := range []any{&store.User{ID: creator, Email: creator + "@test.invalid", Name: "Host", Status: "active"}, &store.Conversation{ID: conversation, Kind: "group", Status: "active", Name: "Test", CreatedByUserID: creator, PostingPolicy: "open"}, &store.ConversationMember{ConversationID: conversation, MemberType: "user", MemberID: creator, Role: "owner"}, &store.RTCIntegrationTarget{IntegrationID: "meet", SessionID: session, ConversationID: conversation, InviterID: creator, TargetType: "native", TargetID: conversation, UpdatedAt: now}} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	payload, _ := json.Marshal(map[string]any{"session": Session{ID: session, ConversationID: conversation, Kind: "meeting", MediaMode: "video", CreatedBy: creator, Status: "open", Version: 2, CreatedAt: now}, "conversation_id": conversation, "notification": map[string]any{"actor_id": creator, "conversation_id": conversation, "message_type": "card", "content": map[string]any{"type": "card", "title": "Meeting", "description": "Meeting started", "url": "/meetings/" + session, "rtc": contracts.Reference{SessionID: session, Purpose: "meeting_started", Version: 1}}}, "purpose": "meeting_started", "message_id": uuid.NewString()})
	event := contracts.Event{Contract: contracts.NotificationVersion, ID: uuid.NewString(), IntegrationID: "meet", SessionID: session, Event: "rtc.message.intent", Version: 2, CreatedAt: now, Payload: payload}
	for range 2 {
		if err := r.Receive(ctx, event); err != nil {
			t.Fatal(err)
		}
	}
	var count int64
	db.Model(&store.Message{}).Count(&count)
	if count != 1 {
		t.Fatalf("messages=%d", count)
	}
	var stored store.Message
	if err := db.First(&stored).Error; err != nil {
		t.Fatal(err)
	}
	var input struct {
		Notification EventNotification `json:"notification"`
	}
	if err := json.Unmarshal(payload, &input); err != nil {
		t.Fatal(err)
	}
	var want, got any
	_ = json.Unmarshal(input.Notification.Content, &want)
	_ = json.Unmarshal(stored.Body, &got)
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("source card changed during delivery: %s", stored.Body)
	}
	// No local RTC tables exist: the bridge must never write the old control plane.
}

func TestAcceptedEventsPersistOneAtomicBroadcast(t *testing.T) {
	db := eventDB(t)
	receiver := EventReceiver{DB: db, IntegrationID: "meet", WriteMessage: testNotificationWriter}
	event := invitationEvent(uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString(), "pending", "rtc.invitation.created", 1)
	for range 2 {
		if err := receiver.Receive(t.Context(), event); err != nil {
			t.Fatal(err)
		}
	}
	var count int64
	if err := db.Model(&store.RTCIntegrationEvent{}).Count(&count).Error; err != nil || count != 1 {
		t.Fatalf("broadcasts=%d err=%v", count, err)
	}
	// A failed stream insert must roll back Inbox and notification writes, so
	// the sender can retry without losing the realtime broadcast.
	if err := db.Migrator().DropTable(&store.RTCIntegrationEvent{}); err != nil {
		t.Fatal(err)
	}
	failed := invitationEvent(uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString(), "pending", "rtc.invitation.created", 1)
	if err := receiver.Receive(t.Context(), failed); err == nil {
		t.Fatal("missing stream table did not fail receive")
	}
	for _, model := range []any{&store.RTCIntegrationInbox{}, &store.RTCNotification{}} {
		if err := db.Model(model).Where("id=?", failed.ID).Count(&count).Error; err != nil || count != 0 {
			t.Fatalf("partial commit: %d %v", count, err)
		}
	}
}

func TestSessionEndedCommitsTerminalCancellationAndBroadcastOnce(t *testing.T) {
	db := eventDB(t)
	receiver := EventReceiver{DB: db, IntegrationID: "meet", WriteMessage: testNotificationWriter}
	session, invitation, user, inviter := uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
	created := invitationEvent(session, invitation, user, inviter, "pending", "rtc.invitation.created", 1)
	if err := receiver.Receive(t.Context(), created); err != nil {
		t.Fatal(err)
	}
	payload, _ := json.Marshal(map[string]any{"session": Session{ID: session, Version: 2, Status: "ended"}})
	ended := contracts.Event{Contract: contracts.NotificationVersion, ID: uuid.NewString(), IntegrationID: "meet", SessionID: session, Event: "rtc.session.ended", Version: 2, CreatedAt: time.Now().UTC(), Payload: payload}
	for range 2 {
		if err := receiver.Receive(t.Context(), ended); err != nil {
			t.Fatal(err)
		}
	}
	var terminal store.RTCIntegrationTerminal
	if err := db.First(&terminal, "integration_id=? AND session_id=?", "meet", session).Error; err != nil || terminal.Version != 2 {
		t.Fatalf("terminal not committed: %+v %v", terminal, err)
	}
	var row store.RTCIntegrationInvitation
	if err := db.First(&row, "invitation_id=?", invitation).Error; err != nil || row.Status != "ended" {
		t.Fatalf("invitation not ended: %+v %v", row, err)
	}
	for _, model := range []any{&store.RTCIntegrationInbox{}, &store.RTCIntegrationEvent{}} {
		var count int64
		if err := db.Model(model).Where("id=?", ended.ID).Count(&count).Error; err != nil || count != 1 {
			t.Fatalf("end persisted %T count=%d err=%v", model, count, err)
		}
	}
	var count int64
	if err := db.Model(&store.RTCNotification{}).Where("invitation_id=? AND event='rtc.invitation.cancelled'", invitation).Count(&count).Error; err != nil || count != 1 {
		t.Fatalf("cancel notification count=%d err=%v", count, err)
	}
}

func TestInvitationMetadataUpdatesPreserveOriginalNotificationAndDeadline(t *testing.T) {
	for _, updateFirst := range []bool{false, true} {
		t.Run(fmt.Sprint(updateFirst), func(t *testing.T) {
			db := eventDB(t)
			receiver := EventReceiver{DB: db, IntegrationID: "meet", WriteMessage: testNotificationWriter}
			session, id, user, inviter := uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
			created := invitationEvent(session, id, user, inviter, "pending", "rtc.invitation.created", 2)
			updated := invitationEvent(session, id, user, uuid.NewString(), "pending", "rtc.invitation.updated", 3)
			updated.ID = uuid.NewSHA1(uuid.NameSpaceOID, []byte(fmt.Sprintf("%s:%s:%d", id, updated.Event, updated.Version))).String()
			// A metadata update cannot extend the original invitation deadline.
			var payload map[string]json.RawMessage
			json.Unmarshal(created.Payload, &payload)
			var first Invitation
			json.Unmarshal(payload["invitation"], &first)
			var change map[string]json.RawMessage
			json.Unmarshal(updated.Payload, &change)
			var current Invitation
			json.Unmarshal(change["invitation"], &current)
			current.ExpiresAt = first.ExpiresAt
			change["invitation"], _ = json.Marshal(current)
			updated.Payload, _ = json.Marshal(change)
			events := []contracts.Event{created, updated, updated, created}
			if updateFirst {
				events = []contracts.Event{updated, created, updated}
			}
			for _, e := range events {
				if err := receiver.Receive(t.Context(), e); err != nil {
					t.Fatal(err)
				}
			}
			var mirror store.RTCIntegrationInvitation
			if err := db.First(&mirror, "invitation_id=?", id).Error; err != nil {
				t.Fatal(err)
			}
			if mirror.InviterID != current.InviterID || mirror.Version != 3 || mirror.CallUUID != id || !mirror.ExpiresAt.Equal(first.ExpiresAt) {
				t.Fatalf("metadata not synchronized: %+v", mirror)
			}
			var notifications []store.RTCNotification
			if err := db.Find(&notifications).Error; err != nil {
				t.Fatal(err)
			}
			if len(notifications) != 1 || notifications[0].ID != created.ID || notifications[0].InvitationID != id {
				t.Fatalf("metadata update changed push identity: %+v", notifications)
			}
			cancelled := invitationEvent(session, id, user, current.InviterID, "cancelled", "rtc.invitation.cancelled", 4)
			if err := receiver.Receive(t.Context(), cancelled); err != nil {
				t.Fatal(err)
			}
			late := updated
			late.Version = 5
			late.ID = uuid.NewSHA1(uuid.NameSpaceOID, []byte(fmt.Sprintf("%s:%s:%d", id, late.Event, late.Version))).String()
			change["invitation_version"] = json.RawMessage("5")
			change["session"], _ = json.Marshal(Session{ID: session, Version: 5, Status: "open"})
			late.Payload, _ = json.Marshal(change)
			if err := receiver.Receive(t.Context(), late); err != nil {
				t.Fatal(err)
			}
			if err := db.First(&mirror, "invitation_id=?", id).Error; err != nil {
				t.Fatal(err)
			}
			if mirror.Status != "cancelled" {
				t.Fatal("metadata update resurrected cancelled invitation")
			}
		})
	}
}

func testNotificationWriter(ctx context.Context, tx *gorm.DB, cmd messageapp.IntegrationNotificationCommand) (messageapp.CreateResult, func(), error) {
	cmd.Finalize = func(_ context.Context, body json.RawMessage) (json.RawMessage, string, error) {
		return body, "meeting", nil
	}
	return messageapp.NewService(messageapp.Dependencies{DB: tx}).CreateIntegrationNotification(ctx, tx, cmd)
}

func TestGenericEventsAreNotBoundToMeetingClient(t *testing.T) {
	db := eventDB(t)
	user := store.User{ID: uuid.NewString(), Email: "generic@test.invalid", Name: "User", Status: "active"}
	if err := db.Create(&user).Error; err != nil {
		t.Fatal(err)
	}
	receiver := EventReceiver{DB: db, IntegrationID: "task-service"}
	event := contracts.Event{Contract: contracts.NotificationVersion, ID: uuid.NewString(), IntegrationID: "task-service", Event: "task.completed", Version: 1, Recipients: []string{user.ID, user.ID}, Payload: json.RawMessage(`{"title":"Done"}`), CreatedAt: time.Now().UTC()}
	for range 2 {
		if err := receiver.Receive(t.Context(), event); err != nil {
			t.Fatal(err)
		}
	}
	var rows []store.RTCIntegrationEvent
	if err := db.Find(&rows).Error; err != nil || len(rows) != 1 {
		t.Fatalf("events=%d err=%v", len(rows), err)
	}
	var payload struct {
		Users   []string        `json:"user_ids"`
		Content json.RawMessage `json:"content"`
	}
	if err := json.Unmarshal(rows[0].Payload, &payload); err != nil || len(payload.Users) != 1 || payload.Users[0] != user.ID || string(payload.Content) != `{"title":"Done"}` {
		t.Fatalf("payload=%s err=%v", rows[0].Payload, err)
	}
}

func TestDeliveryUpdatesDoNotAdvanceInvitationVersionOrReviveCancelledCalls(t *testing.T) {
	db := eventDB(t)
	receiver := EventReceiver{DB: db, IntegrationID: "meet"}
	created := invitationEvent(uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString(), "pending", "rtc.invitation.created", 2)
	decorate := func(event contracts.Event, version int64, allowed bool) contracts.Event {
		var payload map[string]json.RawMessage
		json.Unmarshal(event.Payload, &payload)
		payload["delivery"], _ = json.Marshal(map[string]any{"version": version, "deliverable": allowed, "disabled_devices": []string{"device"}})
		event.Payload, _ = json.Marshal(payload)
		return event
	}
	created = decorate(created, 10, true)
	if err := receiver.Receive(t.Context(), created); err != nil {
		t.Fatal(err)
	}
	var initial struct {
		Invitation Invitation `json:"invitation"`
	}
	json.Unmarshal(created.Payload, &initial)
	updated := invitationEvent(created.SessionID, initial.Invitation.ID, initial.Invitation.UserID, initial.Invitation.InviterID, "pending", "rtc.invitation.delivery", 1765850000123456789)
	updated.ID = uuid.NewSHA1(uuid.NameSpaceOID, []byte(fmt.Sprintf("%s:%s:%d", initial.Invitation.ID, updated.Event, updated.Version))).String()
	var deliveryPayload map[string]json.RawMessage
	json.Unmarshal(updated.Payload, &deliveryPayload)
	deliveryPayload["session"], _ = json.Marshal(Session{ID: created.SessionID, Version: 2, Status: "open"})
	updated.Payload, _ = json.Marshal(deliveryPayload)
	updated = decorate(updated, 20, false)
	// Delivery policy has its own revision; it cannot hide later cancellation.
	if err := receiver.Receive(t.Context(), updated); err != nil {
		t.Fatal(err)
	}
	row := store.RTCIntegrationInvitation{}
	if err := db.First(&row, "invitation_id=?", initial.Invitation.ID).Error; err != nil {
		t.Fatal(err)
	}
	if row.Version != 2 || row.Deliverable || row.DeliveryVersion != 20 {
		t.Fatalf("policy overwrote invitation version: %+v", row)
	}
	cancelled := invitationEvent(created.SessionID, initial.Invitation.ID, initial.Invitation.UserID, initial.Invitation.InviterID, "cancelled", "rtc.invitation.cancelled", 3)
	if err := receiver.Receive(t.Context(), cancelled); err != nil {
		t.Fatal(err)
	}
	if err := db.First(&row, "invitation_id=?", row.InvitationID).Error; err != nil || row.Status != "cancelled" {
		t.Fatalf("cancel lost: %+v %v", row, err)
	}
}

func TestGenericEventMessageUsesCommonUserWriter(t *testing.T) {
	db := eventDB(t)
	user, conversation := uuid.NewString(), uuid.NewString()
	for _, row := range []any{&store.User{ID: user, Email: "task-author@test.invalid", Name: "Author", Status: "active"}, &store.Conversation{ID: conversation, Kind: "group", Status: "active", PostingPolicy: "open", CreatedByUserID: user}, &store.ConversationMember{ConversationID: conversation, MemberID: user, MemberType: "user", Role: "owner"}} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	receiver := EventReceiver{DB: db, IntegrationID: "task-service", WriteMessage: testNotificationWriter}
	payload, _ := json.Marshal(map[string]any{"notification": EventNotification{ActorID: user, ConversationID: conversation, MessageType: "text", Content: json.RawMessage(`{"type":"text","content":"Task finished"}`)}})
	event := contracts.Event{Contract: contracts.NotificationVersion, ID: uuid.NewString(), IntegrationID: "task-service", Event: "task.finished", Version: 1, Payload: payload, CreatedAt: time.Now().UTC()}
	for range 2 {
		if err := receiver.Receive(t.Context(), event); err != nil {
			t.Fatal(err)
		}
	}
	var messages []store.Message
	if err := db.Find(&messages).Error; err != nil || len(messages) != 1 {
		t.Fatal("message retry duplicated writes", len(messages), err)
	}
	message := messages[0]
	if message.ID != event.ID || message.SenderType != "user" || message.SenderID == nil || *message.SenderID != user || message.DelegatedByType != nil {
		t.Fatalf("incorrect sender: %+v", message)
	}
}
