package message

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"app/internal/store"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

const uiChoiceTestBody = `{"type":"ui","version":1,"blocks":[{"type":"row","items":[{"type":"text","text":"发布安排"},{"type":"choice","title":"何时？","selection":"multiple","options":[{"id":"a","label":"今天"},{"id":"b","label":"明天"}]}]}]}`

type uiChoiceNotifications struct {
	messageNotificationRecorder
	recipients []string
	event      ChoiceUpdatedEvent
}

func (n *uiChoiceNotifications) PublishMessageChoiceUpdated(_ context.Context, recipients []string, event ChoiceUpdatedEvent) {
	n.recipients = recipients
	n.event = event
}
func TestUIChoicePrivateVersionAndReliableOutbox(t *testing.T) {
	db := openMessageTestDB(t)
	cmd, appID := seedOwnedGroupChoice(t, db)
	if err := db.Model(&store.Message{}).Where("id=?", cmd.MessageID).Update("body", json.RawMessage(uiChoiceTestBody)).Error; err != nil {
		t.Fatal(err)
	}
	other := store.User{ID: uuid.NewString(), Name: "Other", Email: uuid.NewString() + "@example.com", Status: store.UserStatusActive}
	if err := db.Create(&other).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&store.ConversationMember{ConversationID: cmd.ConversationID, MemberType: "user", MemberID: other.ID, Role: "member", JoinedAt: time.Now(), HistoryVisibleFromSeq: 1}).Error; err != nil {
		t.Fatal(err)
	}
	notifications := &uiChoiceNotifications{}
	service := NewService(Dependencies{DB: db, Notifications: notifications})
	cmd.OptionIDs = []string{"b", "a"}
	first, err := service.SubmitChoiceResponse(t.Context(), cmd)
	if err != nil {
		t.Fatal(err)
	}
	if !first.Created || first.MyChoiceVersion == nil || *first.MyChoiceVersion != 1 || !first.Choice.Private || first.Choice.ResponseCount != 0 || !equalStringSlices(first.Response.OptionIDs, []string{"a", "b"}) {
		t.Fatalf("invalid UI response: %+v", first)
	}
	cmd.OptionIDs = []string{"a", "b"}
	retry, err := service.SubmitChoiceResponse(t.Context(), cmd)
	if err != nil || retry.Created || *retry.MyChoiceVersion != 1 || retry.Response.ID != first.Response.ID {
		t.Fatalf("retry %+v %v", retry, err)
	}
	if len(notifications.recipients) != 1 || notifications.recipients[0] != cmd.AccountID || notifications.event.Change.Seq != 0 || notifications.event.MyChoiceVersion == nil {
		t.Fatalf("private notification %+v", notifications)
	}
	var events int64
	db.Model(&store.ConversationEvent{}).Where("conversation_id=?", cmd.ConversationID).Count(&events)
	if events != 0 {
		t.Fatal("private answer entered public event stream")
	}
	var outbox []store.AppEventOutbox
	if err := db.Where("app_id=? AND event=?", appID, "choice.response_created").Find(&outbox).Error; err != nil || len(outbox) != 1 {
		t.Fatalf("outbox %d %v", len(outbox), err)
	}
	if !json.Valid(outbox[0].Payload) {
		t.Fatal("invalid reliable event")
	}
	snapshot, err := service.ListChoiceSnapshots(t.Context(), ListChoiceSnapshotsCommand{AccountID: other.ID, ConversationID: cmd.ConversationID, MessageIDs: []string{cmd.MessageID}})
	if err != nil || snapshot.MyChoiceVersion != 0 || len(snapshot.Snapshots[0].Choice.MyOptionIDs) != 0 || snapshot.Snapshots[0].Choice.ResponseCount != 0 {
		t.Fatalf("other user's snapshot %+v %v", snapshot, err)
	}
	cmd.OptionIDs = []string{"a"}
	if _, err := service.SubmitChoiceResponse(t.Context(), cmd); ErrorCodeOf(err) != CodeConflict {
		t.Fatalf("different-answer retry: %v", err)
	}
	// A disabled sender cannot silently lose its outbox notification.
	if err := db.Model(&store.App{}).Where("id=?", appID).Update("enabled", false).Error; err != nil {
		t.Fatal(err)
	}
	cmd.AccountID = other.ID
	if _, err := service.SubmitChoiceResponse(t.Context(), cmd); ErrorCodeOf(err) != CodeForbidden {
		t.Fatalf("disabled sender: %v", err)
	}
	var count int64
	db.Model(&store.MessageChoiceResponse{}).Where("user_id=?", other.ID).Count(&count)
	if count != 0 {
		t.Fatal("answer survived rejected sender")
	}
}
func TestUIChoiceOutboxFailureRollsBackVersion(t *testing.T) {
	db := openMessageTestDB(t)
	cmd, _ := seedOwnedGroupChoice(t, db)
	db.Model(&store.Message{}).Where("id=?", cmd.MessageID).Update("body", json.RawMessage(uiChoiceTestBody))
	if err := db.Callback().Create().Before("gorm:create").Register("test:ui-outbox-fail", func(tx *gorm.DB) {
		if tx.Statement.Table == "app_event_outbox" {
			tx.AddError(errors.New("unavailable"))
		}
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := NewService(Dependencies{DB: db}).SubmitChoiceResponse(t.Context(), cmd); err == nil {
		t.Fatal("expected atomic rollback")
	}
	var responses, versions int64
	db.Model(&store.MessageChoiceResponse{}).Count(&responses)
	db.Model(&store.MessageUIChoiceVersion{}).Count(&versions)
	if responses != 0 || versions != 0 {
		t.Fatalf("partial answer commit: %d %d", responses, versions)
	}
}
