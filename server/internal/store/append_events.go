package store

import (
	"encoding/json"
	"time"

	"gorm.io/gorm"
)

const (
	EventMessageUpdated   = "message.updated"
	EventMessageRevoked   = "message.revoked"
	EventReactionsUpdated = "message.reactions_updated"
	EventChoiceUpdated    = "message.choice_updated"
)

type ConversationEvent struct {
	ConversationID string          `gorm:"type:uuid;primaryKey" json:"-"`
	Seq            int64           `gorm:"primaryKey;autoIncrement:false" json:"seq"`
	EventType      string          `gorm:"size:64;not null" json:"type"`
	MessageID      string          `gorm:"type:uuid" json:"message_id,omitempty"`
	MessageSeq     int64           `json:"message_seq,omitempty"`
	Revision       *int64          `json:"revision,omitempty"`
	Payload        json.RawMessage `gorm:"type:jsonb;serializer:json" json:"payload"`
	CreatedAt      time.Time       `gorm:"primaryKey" json:"-"`
}

// AppendConversationEventTx shares the caller's transaction and conversation
// lock. A rollback must undo both the allocation and the event insert.
func AppendConversationEventTx(tx *gorm.DB, event *ConversationEvent) error {
	result := tx.Raw("UPDATE conversations SET last_event_seq = last_event_seq + 1 WHERE id = ? RETURNING last_event_seq", event.ConversationID).Scan(&event.Seq)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return gorm.ErrRecordNotFound
	}
	if event.Payload == nil {
		event.Payload = json.RawMessage("{}")
	}
	event.CreatedAt = time.Now().UTC()
	return tx.Create(event).Error
}
