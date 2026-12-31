package httpserver

import (
	"context"

	"encoding/json"
	"errors"
	"io"
	"strings"

	"net/http"

	messageapp "app/internal/application/message"
	"app/internal/realtime"
	"app/internal/store"

	contracts "app/internal/meetingprotocol"

	"gorm.io/gorm"
)

func integrationDecode(w http.ResponseWriter, r *http.Request, value any) error {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(value); err != nil {
		return err
	}
	var trailing any
	if decoder.Decode(&trailing) != io.EOF {
		return errors.New("trailing JSON")
	}
	return nil
}
func (s *Server) notifyMeetingEvent(event contracts.Event) error {
	var users []string
	if !strings.HasPrefix(event.Event, "rtc.") {
		var payload struct {
			UserIDs   []string        `json:"user_ids"`
			MessageID string          `json:"message_id"`
			Content   json.RawMessage `json:"content"`
		}
		if err := json.Unmarshal(event.Payload, &payload); err != nil {
			return err
		}
		envelope := realtime.NewEvent(event.Event, payload.Content)
		envelope.ID = event.ID
		s.realtime.SendToUsers(payload.UserIDs, envelope)
		return s.notifyIntegrationMessage(event.ID, payload.MessageID, false, nil)
	}
	if err := s.db.Table("rtc_integration_targets t").Distinct("m.member_id").Joins("JOIN conversation_members m ON m.conversation_id=t.conversation_id AND m.member_type='user' AND m.left_at IS NULL").Where("t.integration_id=? AND t.session_id=?", event.IntegrationID, event.SessionID).Pluck("m.member_id", &users).Error; err != nil {
		return err
	}
	envelope := realtime.NewEvent(event.Event, map[string]any{"session_id": event.SessionID, "version": event.Version, "occurred_at": event.CreatedAt})
	envelope.ID = event.ID
	s.realtime.SendToUsers(users, envelope)
	if event.Event == "rtc.message.intent" {
		var payload struct {
			MessageID string                   `json:"message_id"`
			Change    *store.ConversationEvent `json:"change"`
		}
		if err := json.Unmarshal(event.Payload, &payload); err != nil {
			return err
		}
		return s.notifyIntegrationMessage(event.ID, payload.MessageID, true, payload.Change)
	}
	return nil
}

func (s *Server) notifyIntegrationMessage(eventID, messageID string, alwaysMuted bool, change *store.ConversationEvent) error {
	if messageID == "" {
		return nil
	}
	var message store.Message
	if err := s.db.First(&message, "id=?", messageID).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil
		}
		return err
	}
	var recipients []string
	if err := s.db.Model(&store.ConversationMember{}).Where("conversation_id=? AND member_type='user' AND left_at IS NULL AND history_visible_from_seq<=?", message.ConversationID, message.Seq).Pluck("member_id", &recipients).Error; err != nil {
		return err
	}
	muted := map[string]bool{}
	if !alwaysMuted {
		muted = s.loadNotificationMutedTargets(context.Background(), message.ConversationID, recipients)
	}
	for _, id := range recipients {
		envelope := realtimeMessageCreatedEvent(messageResponse{ContentVersion: max(1, message.ContentVersion), ID: message.ID, ConversationID: message.ConversationID, Seq: message.Seq, Body: message.Body, Sender: messageSenderResponse{Type: message.SenderType, ID: senderID(message.SenderID)}, CreatedAt: message.CreatedAt, Reactions: []messageReactionResponse{}}, alwaysMuted || muted[id])
		if change != nil {
			// Use the full per-user view so an updated card retains its reactions,
			// topic and revoked state on clients that consume complete messages.
			pages, err := messageapp.ReadWindows(s.db, id, []messageapp.SyncWindow{{ID: message.ConversationID, From: 1, Through: message.Seq, Seqs: []int64{message.Seq}, Limit: 1}}, true)
			if err != nil {
				return err
			}
			page := pages[message.ConversationID]
			if page == nil || len(page.Messages) == 0 {
				continue
			}
			change.ConversationID = message.ConversationID
			envelope = withConversationChange(realtimeMessageUpdatedEvent(legacyMessageResponse(page.Messages[0])), *change)
		}
		envelope.ID = eventID
		s.realtime.SendToUsers([]string{id}, envelope)
	}
	return nil
}

func senderID(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

func (s *Server) startNotificationEvents(ctx context.Context) error {
	var cursor int64
	if err := s.db.WithContext(ctx).Model(&store.RTCIntegrationEvent{}).Select("COALESCE(MAX(seq),0)").Scan(&cursor).Error; err != nil {
		return err
	}
	go s.runMeetingEvents(ctx, cursor)
	return nil
}
