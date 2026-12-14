package store

import (
	"errors"
	"testing"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

func TestConversationEventRollbackAndIndependentHead(t *testing.T) {
	db, conv := newAppendFixture(t)
	stop := errors.New("rollback")
	for i, want := range []int64{1, 2, 2} {
		e := ConversationEvent{ConversationID: conv.ID, MessageID: uuid.NewString(), MessageSeq: 10, EventType: EventReactionsUpdated}
		err := db.Transaction(func(tx *gorm.DB) error {
			if err := AppendConversationEventTx(tx, &e); err != nil {
				return err
			}
			if e.Seq != want {
				t.Fatalf("seq %d, want %d", e.Seq, want)
			}
			if i == 1 {
				return stop
			}
			return nil
		})
		if (i == 1 && err != stop) || (i != 1 && err != nil) {
			t.Fatalf("transaction %d: %v", i, err)
		}
	}
	var stored Conversation
	if err := db.First(&stored, "id = ?", conv.ID).Error; err != nil {
		t.Fatal(err)
	}
	var rows []ConversationEvent
	if err := db.Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if len(rows) != 2 || stored.LastEventSeq != 2 || stored.LastMessageSeq != 0 || !stored.UpdatedAt.Equal(conv.UpdatedAt) {
		t.Fatalf("head %+v, events %+v", stored, rows)
	}
}
