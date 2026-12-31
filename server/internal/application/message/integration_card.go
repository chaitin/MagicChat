package message

import (
	"context"
	"encoding/json"
	"time"

	"app/internal/meetingprotocol"
	"app/internal/store"
	"gorm.io/gorm"
)

func findMeetingCard(ctx context.Context, tx *gorm.DB, cmd IntegrationNotificationCommand) (store.Message, bool, error) {
	query := applyOnlineStoredMessageWindow(tx).Where("id=? AND conversation_id=? AND client_message_id=?", cmd.MessageID, cmd.ConversationID, cmd.ClientMessageID).Limit(1)
	if store.MessagePartitioningEnabled(tx) {
		var registry store.MessageRegistry
		result := query.Find(&registry)
		if result.Error != nil || result.RowsAffected == 0 {
			return store.Message{}, false, result.Error
		}
		value, err := store.LoadMessageByRegistry(ctx, tx, registry)
		return value, err == nil, err
	}
	var value store.Message
	result := query.Find(&value)
	return value, result.RowsAffected > 0, result.Error
}

// updateMeetingCard runs under the conversation lock held by the notification
// writer. The source-scoped client message ID binds the card to its producer.
func (s *Service) updateMeetingCard(ctx context.Context, tx *gorm.DB, cmd IntegrationNotificationCommand, existing store.Message) (store.Message, store.ConversationEvent, error) {
	var current, incoming struct {
		Type string                     `json:"type"`
		RTC  *meetingprotocol.Reference `json:"rtc"`
	}
	for _, value := range []struct {
		raw json.RawMessage
		out any
	}{{existing.Body, &current}, {cmd.Body, &incoming}} {
		if err := json.Unmarshal(value.raw, value.out); err != nil {
			return existing, store.ConversationEvent{}, InvalidRequestError("会议卡片格式错误", err)
		}
	}
	if current.Type != "card" || incoming.Type != "card" || current.RTC == nil || incoming.RTC == nil ||
		!current.RTC.Valid() || !incoming.RTC.Valid() || current.RTC.SessionID != cmd.MeetingSessionID || incoming.RTC.SessionID != cmd.MeetingSessionID {
		return existing, store.ConversationEvent{}, InvalidRequestError("会议卡片引用不一致", nil)
	}
	// Terminal cards and revoked/deleted messages are never reopened. Replays
	// with the same or an older resource version produce no new sync event.
	if existing.RevokedAt != nil || existing.DeletedAt != nil || current.RTC.Purpose == "session_ended" || incoming.RTC.Version <= current.RTC.Version {
		return existing, store.ConversationEvent{}, nil
	}
	body, summary, err := cmd.Finalize(ctx, cmd.Body)
	if err != nil {
		return existing, store.ConversationEvent{}, err
	}
	version := max(1, existing.ContentVersion) + 1
	now := time.Now().UTC()
	if err := tx.Model(&store.Message{}).Where("id=? AND conversation_id=? AND created_at=?", existing.ID, existing.ConversationID, existing.CreatedAt).
		Updates(map[string]any{"body": body, "summary": summary, "updated_at": now, "content_version": version}).Error; err != nil {
		return existing, store.ConversationEvent{}, err
	}
	// Updating an older card must not reorder the conversation or replace the
	// preview of a newer message, nor advance its message/unread sequence.
	if err := tx.Model(&store.Conversation{}).Where("id=? AND last_message_id=?", existing.ConversationID, existing.ID).
		Update("last_message_summary", summary).Error; err != nil {
		return existing, store.ConversationEvent{}, err
	}
	change := store.ConversationEvent{ConversationID: existing.ConversationID, MessageID: existing.ID, MessageSeq: existing.Seq,
		EventType: store.EventMessageUpdated, Revision: &version}
	if err := store.AppendConversationEventTx(tx, &change); err != nil {
		return existing, store.ConversationEvent{}, err
	}
	existing.Body, existing.Summary, existing.UpdatedAt, existing.ContentVersion = body, summary, now, version
	return existing, change, nil
}
