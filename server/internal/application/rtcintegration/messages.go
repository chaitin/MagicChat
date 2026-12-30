package rtcintegration

import (
	"app/internal/application/message"
	"context"
	"encoding/json"
	"errors"
	"unicode/utf8"

	"app/internal/meetingprotocol"
	"github.com/google/uuid"

	"gorm.io/gorm"
)

type EventNotification struct {
	ActorID        string          `json:"actor_id"`
	ActorSID       string          `json:"actor_sid"`
	ConversationID string          `json:"conversation_id"`
	MessageType    string          `json:"message_type"`
	Content        json.RawMessage `json:"content"`
}
type NotificationWriter func(context.Context, *gorm.DB, message.IntegrationNotificationCommand) (message.CreateResult, func(), error)

func (s *EventReceiver) recordMessage(ctx context.Context, tx *gorm.DB, n *EventNotification, id, client, sessionID, purpose string, version int64) (message.CreateResult, error) {
	if n == nil || s.WriteMessage == nil {
		return message.CreateResult{}, errors.New("notification content/writer required")
	}
	var body struct {
		Type string                     `json:"type"`
		RTC  *meetingprotocol.Reference `json:"rtc"`
	}
	if len(n.Content) > 16<<10 || !utf8.Valid(n.Content) || json.Unmarshal(n.Content, &body) != nil || body.Type != n.MessageType || (n.MessageType != "text" && n.MessageType != "markdown" && n.MessageType != "card") {
		return message.CreateResult{}, errors.New("invalid notification content")
	}
	key := "event:" + id
	if sessionID != "" {
		if n.MessageType != "card" || body.RTC == nil || !body.RTC.Valid() || body.RTC.SessionID != sessionID || body.RTC.Purpose != purpose || body.RTC.Version > version {
			return message.CreateResult{}, errors.New("invalid meeting card reference")
		}
		// A different integration cannot claim or update this producer's card.
		key = "event:" + uuid.NewSHA1(uuid.NameSpaceOID, []byte(client+":"+id)).String()
	}
	result, _, err := s.WriteMessage(ctx, tx, message.IntegrationNotificationCommand{ClientID: client, ActorID: n.ActorID, ConversationID: n.ConversationID, ClientMessageID: key, MessageID: id, Body: n.Content, MeetingSessionID: sessionID})
	return result, err
}
