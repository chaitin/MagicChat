package rtcintegration

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	messageapp "app/internal/application/message"
	contracts "app/internal/meetingprotocol"
	"app/internal/store"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

func meetingCardFixture(t *testing.T) (*gorm.DB, EventReceiver, func(string, int64) contracts.Event) {
	t.Helper()
	db := eventDB(t)
	actor, conversation, session, messageID := uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
	for _, row := range []any{
		&store.User{ID: actor, Email: actor + "@test.invalid", Name: "Host", Status: "active"},
		&store.Conversation{ID: conversation, Kind: "group", Status: "active", PostingPolicy: "open", CreatedByUserID: actor},
		&store.ConversationMember{ConversationID: conversation, MemberType: "user", MemberID: actor, Role: "owner", HistoryVisibleFromSeq: 1},
		&store.RTCIntegrationTarget{IntegrationID: "meet", SessionID: session, ConversationID: conversation, InviterID: actor, TargetType: "native", TargetID: conversation},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	writer := func(ctx context.Context, tx *gorm.DB, cmd messageapp.IntegrationNotificationCommand) (messageapp.CreateResult, func(), error) {
		cmd.Finalize = func(_ context.Context, raw json.RawMessage) (json.RawMessage, string, error) {
			var body struct {
				Description string `json:"description"`
			}
			if err := json.Unmarshal(raw, &body); err != nil {
				return nil, "", err
			}
			return raw, body.Description, nil
		}
		return messageapp.NewService(messageapp.Dependencies{DB: tx}).CreateIntegrationNotification(ctx, tx, cmd)
	}
	event := func(purpose string, version int64) contracts.Event {
		status, description := "open", "会议已发起"
		reference := contracts.Reference{SessionID: session, Purpose: purpose, Version: version, Kind: "meeting", MediaMode: "video"}
		if purpose == "session_ended" {
			status, description = "ended", "会议已结束"
			duration := int64(125)
			reference.DurationSeconds = &duration
		}
		body, _ := json.Marshal(map[string]any{"type": "card", "title": "视频会议", "description": description, "url": "/meetings/" + session, "rtc": reference})
		payload, _ := json.Marshal(map[string]any{"session": Session{ID: session, Kind: "meeting", MediaMode: "video", Status: status, Version: version}, "purpose": purpose, "conversation_id": conversation, "message_id": messageID,
			"notification": EventNotification{ActorID: actor, ConversationID: conversation, MessageType: "card", Content: body}})
		return contracts.Event{Contract: contracts.NotificationVersion, ID: uuid.NewString(), IntegrationID: "meet", SessionID: session, Event: "rtc.message.intent", Version: version, Payload: payload, CreatedAt: time.Now().UTC()}
	}
	return db, EventReceiver{DB: db, IntegrationID: "meet", WriteMessage: writer}, event
}

func TestMeetingEndUpdatesOriginalCardWithoutAddingUnreadOrMovingMessages(t *testing.T) {
	for _, newer := range []bool{false, true} {
		t.Run(map[bool]string{false: "last-message", true: "older-message"}[newer], func(t *testing.T) {
			db, receiver, event := meetingCardFixture(t)
			if err := receiver.Receive(t.Context(), event("meeting_started", 1)); err != nil {
				t.Fatal(err)
			}
			var original store.Message
			if err := db.First(&original).Error; err != nil {
				t.Fatal(err)
			}
			var before store.Conversation
			if newer {
				later := store.Message{ID: uuid.NewString(), ConversationID: original.ConversationID, Seq: 2, SenderType: original.SenderType, SenderID: original.SenderID, Body: json.RawMessage(`{"type":"text","content":"later"}`), Summary: "later", CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC()}
				if err := db.Create(&later).Error; err != nil {
					t.Fatal(err)
				}
				if err := db.Model(&store.Conversation{}).Where("id=?", original.ConversationID).Updates(map[string]any{"last_message_id": later.ID, "last_message_seq": later.Seq, "last_message_summary": later.Summary, "last_message_at": later.CreatedAt}).Error; err != nil {
					t.Fatal(err)
				}
			}
			if err := db.First(&before, "id=?", original.ConversationID).Error; err != nil {
				t.Fatal(err)
			}
			ended := event("session_ended", 42)
			for _, next := range []contracts.Event{ended, ended, event("session_ended", 42), event("meeting_started", 1)} {
				if err := receiver.Receive(t.Context(), next); err != nil {
					t.Fatal(err)
				}
			}
			var rows []store.Message
			if err := db.Order("seq").Find(&rows).Error; err != nil {
				t.Fatal(err)
			}
			want := 1
			if newer {
				want = 2
			}
			if len(rows) != want || rows[0].ID != original.ID || rows[0].Seq != original.Seq || !rows[0].CreatedAt.Equal(original.CreatedAt) {
				t.Fatalf("card moved or duplicated: %+v", rows)
			}
			if rows[0].ContentVersion != original.ContentVersion+1 {
				t.Fatalf("content version did not advance exactly once: before=%d after=%d", original.ContentVersion, rows[0].ContentVersion)
			}
			var body struct {
				RTC contracts.Reference `json:"rtc"`
			}
			if err := json.Unmarshal(rows[0].Body, &body); err != nil {
				t.Fatal(err)
			}
			if body.RTC.Purpose != "session_ended" || body.RTC.DurationSeconds == nil || *body.RTC.DurationSeconds != 125 {
				t.Fatalf("card not ended: %s", rows[0].Body)
			}
			var after store.Conversation
			if err := db.First(&after, "id=?", original.ConversationID).Error; err != nil {
				t.Fatal(err)
			}
			if after.LastMessageSeq != before.LastMessageSeq || *after.LastMessageID != *before.LastMessageID || !after.LastMessageAt.Equal(*before.LastMessageAt) || after.LastEventSeq != 1 {
				t.Fatalf("incorrect conversation position: %+v", after)
			}
			if newer && after.LastMessageSummary != "later" {
				t.Fatal("overwrote a newer message preview")
			}
			if !newer && after.LastMessageSummary != "会议已结束" {
				t.Fatal("last card preview was not updated")
			}
			var member store.ConversationMember
			if err := db.First(&member, "conversation_id=?", original.ConversationID).Error; err != nil {
				t.Fatal(err)
			}
			if member.LastReadSeq != 0 {
				t.Fatal("update changed read position")
			}
			var changes []store.ConversationEvent
			if err := db.Find(&changes).Error; err != nil {
				t.Fatal(err)
			}
			if len(changes) != 1 || changes[0].EventType != store.EventMessageUpdated || changes[0].MessageSeq != original.Seq || changes[0].Revision == nil || *changes[0].Revision != rows[0].ContentVersion {
				t.Fatalf("missing durable card update: %+v", changes)
			}
		})
	}
}

func TestMeetingEndBeforeStartProducesOnlyOneEndedCard(t *testing.T) {
	db, receiver, event := meetingCardFixture(t)
	for _, next := range []contracts.Event{event("session_ended", 2), event("meeting_started", 1)} {
		if err := receiver.Receive(t.Context(), next); err != nil {
			t.Fatal(err)
		}
	}
	var rows []store.Message
	if err := db.Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0].Summary != "会议已结束" {
		t.Fatalf("terminal card reopened or duplicated: %+v", rows)
	}
}

func TestMeetingEndDoesNotRestoreRevokedOrDeletedCards(t *testing.T) {
	for _, column := range []string{"revoked_at", "deleted_at"} {
		t.Run(column, func(t *testing.T) {
			db, receiver, event := meetingCardFixture(t)
			if err := receiver.Receive(t.Context(), event("meeting_started", 1)); err != nil {
				t.Fatal(err)
			}
			if err := db.Model(&store.Message{}).Where("seq=1").Update(column, time.Now().UTC()).Error; err != nil {
				t.Fatal(err)
			}
			if err := receiver.Receive(t.Context(), event("session_ended", 2)); err != nil {
				t.Fatal(err)
			}
			var rows []store.Message
			if err := db.Find(&rows).Error; err != nil {
				t.Fatal(err)
			}
			if len(rows) != 1 || rows[0].Summary != "会议已发起" || (rows[0].RevokedAt == nil && rows[0].DeletedAt == nil) {
				t.Fatalf("restored removed card: %+v", rows)
			}
		})
	}
}

func TestMeetingCardUpdateAndSyncEventRollbackTogether(t *testing.T) {
	db, receiver, event := meetingCardFixture(t)
	if err := receiver.Receive(t.Context(), event("meeting_started", 1)); err != nil {
		t.Fatal(err)
	}
	if err := db.Callback().Create().Before("gorm:create").Register("test:card-sync-event", func(tx *gorm.DB) {
		if tx.Statement.Table == "conversation_events" {
			tx.AddError(errors.New("sync event unavailable"))
		}
	}); err != nil {
		t.Fatal(err)
	}
	ended := event("session_ended", 42)
	if err := receiver.Receive(t.Context(), ended); err == nil {
		t.Fatal("card update committed without its sync event")
	}
	var stored store.Message
	if err := db.First(&stored).Error; err != nil {
		t.Fatal(err)
	}
	if stored.Summary != "会议已发起" {
		t.Fatal("failed update changed the card")
	}
	if err := db.Callback().Create().Remove("test:card-sync-event"); err != nil {
		t.Fatal(err)
	}
	if err := receiver.Receive(t.Context(), ended); err != nil {
		t.Fatal(err)
	}
	if err := db.First(&stored).Error; err != nil {
		t.Fatal(err)
	}
	if stored.Summary != "会议已结束" {
		t.Fatal("retry did not update the original card")
	}
}

func TestMeetingCardKeepsOriginalAuthorWhenDestinationInviterChanges(t *testing.T) {
	db, receiver, event := meetingCardFixture(t)
	if err := receiver.Receive(t.Context(), event("meeting_started", 1)); err != nil {
		t.Fatal(err)
	}
	var original store.Message
	if err := db.First(&original).Error; err != nil {
		t.Fatal(err)
	}
	actor := uuid.NewString()
	if err := db.Create(&store.User{ID: actor, Email: actor + "@test.invalid", Name: "Another member", Status: "active"}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&store.ConversationMember{ConversationID: original.ConversationID, MemberType: "user", MemberID: actor, Role: "member"}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&store.RTCIntegrationTarget{}).Where("conversation_id=?", original.ConversationID).Update("inviter_id", actor).Error; err != nil {
		t.Fatal(err)
	}
	ended := event("session_ended", 42)
	var payload map[string]any
	if err := json.Unmarshal(ended.Payload, &payload); err != nil {
		t.Fatal(err)
	}
	payload["notification"].(map[string]any)["actor_id"] = actor
	ended.Payload, _ = json.Marshal(payload)
	if err := receiver.Receive(t.Context(), ended); err != nil {
		t.Fatal(err)
	}
	var rows []store.Message
	if err := db.Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || *rows[0].SenderID != *original.SenderID || rows[0].Summary != "会议已结束" {
		t.Fatalf("card attribution or identity changed: %+v", rows)
	}
}

func TestMeetingCardCannotBeClaimedByAnotherIntegration(t *testing.T) {
	db, receiver, event := meetingCardFixture(t)
	if err := receiver.Receive(t.Context(), event("meeting_started", 1)); err != nil {
		t.Fatal(err)
	}
	var target store.RTCIntegrationTarget
	if err := db.First(&target).Error; err != nil {
		t.Fatal(err)
	}
	target.IntegrationID = "another-integration"
	if err := db.Create(&target).Error; err != nil {
		t.Fatal(err)
	}
	ended := event("session_ended", 42)
	ended.IntegrationID = target.IntegrationID
	receiver.IntegrationID = target.IntegrationID
	if err := receiver.Receive(t.Context(), ended); err == nil {
		t.Fatal("another integration updated the card")
	}
	var rows []store.Message
	if err := db.Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0].Summary != "会议已发起" {
		t.Fatal("another integration mutated the original card")
	}
}
