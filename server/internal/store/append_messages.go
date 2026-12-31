package store

import (
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// AppendMessagesTx appends new messages in order and advances the conversation
// head once. The caller owns the transaction and must have locked (or just
// created) the conversation. On error the caller must roll back the transaction.
// The assigned IDs and sequences and the updated head are valid after commit.
func AppendMessagesTx(tx *gorm.DB, conversation *Conversation, messages ...*Message) error {
	if len(messages) == 0 {
		return nil
	}
	for i, message := range messages {
		message.ID = uuid.NewString()
		message.ConversationID = conversation.ID
		message.Seq = conversation.LastMessageSeq + int64(i) + 1
		if err := tx.Create(message).Error; err != nil {
			return err
		}
		if err := indexUIMessageTx(tx, message); err != nil {
			return err
		}
	}
	last := messages[len(messages)-1]
	result := tx.Model(&Conversation{}).Where("id = ?", conversation.ID).Updates(map[string]any{
		"last_message_at": last.CreatedAt, "last_message_id": last.ID,
		"last_message_seq": last.Seq, "last_message_summary": last.Summary, "updated_at": last.UpdatedAt,
	})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return gorm.ErrRecordNotFound
	}
	id, at := last.ID, last.CreatedAt
	conversation.LastMessageID = &id
	conversation.LastMessageAt = &at
	conversation.LastMessageSeq = last.Seq
	conversation.LastMessageSummary = last.Summary
	conversation.UpdatedAt = last.UpdatedAt
	return nil
}
