package store

import (
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

func newAppendFixture(t *testing.T) (*gorm.DB, Conversation) {
	t.Helper()
	db := openTestDB(t)
	user := User{ID: uuid.NewString(), Email: "append@example.test", Name: "Sender", PasswordHash: "hash", Status: UserStatusActive}
	if err := db.Create(&user).Error; err != nil {
		t.Fatal(err)
	}
	conversation := Conversation{ID: uuid.NewString(), Kind: ConversationKindGroup, Name: "Append", CreatedByUserID: user.ID, Status: ConversationStatusActive, PostingPolicy: ConversationPostingPolicyOpen, Visibility: ConversationVisibilityPrivate}
	if err := db.Create(&conversation).Error; err != nil {
		t.Fatal(err)
	}
	return db, conversation
}

func appendDraft(summary string, at time.Time) Message {
	return Message{SenderType: MessageSenderTypeSystem, Body: []byte(`{"type":"system_event"}`), Summary: summary, CreatedAt: at, UpdatedAt: at}
}

func TestAppendMessagesTxAdvancesHeadAcrossAppends(t *testing.T) {
	db, conv := newAppendFixture(t)
	now := time.Now().UTC()
	first, second, third := appendDraft("first", now), appendDraft("second", now.Add(time.Second)), appendDraft("third", now.Add(time.Minute))
	if err := db.Transaction(func(tx *gorm.DB) error {
		if err := AppendMessagesTx(tx, &conv, &first, &second); err != nil {
			return err
		}
		return AppendMessagesTx(tx, &conv, &third)
	}); err != nil {
		t.Fatal(err)
	}
	var rows []Message
	if err := db.Where("conversation_id = ?", conv.ID).Order("seq").Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if len(rows) != 3 {
		t.Fatalf("got %d messages, want 3", len(rows))
	}
	for i, m := range []Message{first, second, third} {
		if m.ID == "" || rows[i].ID != m.ID || rows[i].Seq != int64(i+1) || rows[i].Summary != m.Summary {
			t.Fatalf("unexpected message at index %d: %+v", i, rows[i])
		}
	}
	var stored Conversation
	if err := db.First(&stored, "id = ?", conv.ID).Error; err != nil {
		t.Fatal(err)
	}
	for _, c := range []Conversation{conv, stored} {
		if c.LastMessageSeq != 3 || c.LastMessageID == nil || *c.LastMessageID != third.ID || c.LastMessageSummary != third.Summary || c.LastMessageAt == nil || !c.LastMessageAt.Equal(third.CreatedAt) || !c.UpdatedAt.Equal(third.UpdatedAt) {
			t.Fatalf("unexpected conversation head: %+v", c)
		}
	}
}

func TestAppendMessagesTxHeadFailureRollsBackBatch(t *testing.T) {
	db, conv := newAppendFixture(t)
	if err := db.Exec("CREATE TRIGGER reject_head BEFORE UPDATE OF last_message_seq ON conversations BEGIN SELECT RAISE(ABORT, 'forced head failure'); END").Error; err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	first, second := appendDraft("first", now), appendDraft("second", now)
	err := db.Transaction(func(tx *gorm.DB) error { return AppendMessagesTx(tx, &conv, &first, &second) })
	if err == nil || !strings.Contains(err.Error(), "forced head failure") {
		t.Fatalf("unexpected error: %v", err)
	}
	var count int64
	if err := db.Model(&Message{}).Where("conversation_id = ?", conv.ID).Count(&count).Error; err != nil {
		t.Fatal(err)
	}
	var stored Conversation
	if err := db.First(&stored, "id = ?", conv.ID).Error; err != nil {
		t.Fatal(err)
	}
	if count != 0 || stored.LastMessageSeq != 0 || conv.LastMessageSeq != 0 {
		t.Fatalf("failed append left messages=%d, db seq=%d, memory seq=%d", count, stored.LastMessageSeq, conv.LastMessageSeq)
	}
}
