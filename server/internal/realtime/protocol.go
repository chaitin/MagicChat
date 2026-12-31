package realtime

import (
	"encoding/json"

	"github.com/google/uuid"
)

const (
	ProtocolVersion = 1
	ProtocolV2      = 2

	KindRequest  = "request"
	KindResponse = "response"
	KindEvent    = "event"

	EventMessageCreated          = "message.created"
	EventMessageUpdated          = "message.updated"
	EventMessageReactionsUpdated = "message.reactions_updated"
	EventMemberMentioned         = "conversation.member_mentioned"
	EventMemberChoiceReceived    = "conversation.member_choice_received"
	EventMessageChoiceUpdated    = "message.choice_updated"
	EventConversationMuteUpdated = "conversation.mute_updated"
	EventConversationPinUpdated  = "conversation.pin_updated"
	EventConversationReadUpdated = "conversation.read_updated"
	EventConversationRemoved     = "conversation.removed"
	EventConversationRestored    = "conversation.restored"
	EventTopicCreated            = "topic.created"
	EventTopicParticipated       = "topic.participated"
	EventTopicArchived           = "topic.archived"
	EventTopicClosed             = "topic.closed"
	EventConversationStatus      = "conversation.status"
	EventSystemReady             = "system.ready"
	EventRTCInvitationCreated    = "rtc.invitation.created"
	EventRTCInvitationUpdated    = "rtc.invitation.updated"
	EventRTCSessionUpdated       = "rtc.session.updated"
	EventRTCParticipantUpdated   = "rtc.participant.updated"
	EventRTCConnectionUpdated    = "rtc.connection.updated"
	EventRTCSessionEnded         = "rtc.session.ended"
	EventRTCSyncRequired         = "rtc.sync.required"
)

type Envelope struct {
	Stream         string `json:"stream,omitempty"`
	ConversationID string `json:"conversation_id,omitempty"`
	Seq            int64  `json:"seq,omitempty"`
	v2             *Envelope
	V              int             `json:"v"`
	Kind           string          `json:"kind"`
	Cursor         int64           `json:"cursor,omitempty"`
	ID             string          `json:"id,omitempty"`
	Method         string          `json:"method,omitempty"`
	Event          string          `json:"event,omitempty"`
	ReplyTo        string          `json:"reply_to,omitempty"`
	OK             *bool           `json:"ok,omitempty"`
	Payload        json.RawMessage `json:"payload,omitempty"`
	Error          *ErrorPayload   `json:"error,omitempty"`
}

// WithV2 keeps a single publication for all the recipient's connections.
// Only the selected wire representation is enqueued.
func (e Envelope) WithV2(stream, event, conversationID string, seq int64, payload any) Envelope {
	v := e
	v.V, v.Stream, v.Event, v.ConversationID, v.Seq = ProtocolV2, stream, event, conversationID, seq
	if payload != nil {
		v.Payload = mustMarshalPayload(payload)
	}
	e.v2 = &v
	return e
}

func (e Envelope) forVersion(version int) Envelope {
	if version != ProtocolV2 {
		e.v2 = nil
		return e
	}
	if e.v2 != nil {
		return *e.v2
	}
	e.V = ProtocolV2
	if e.Kind != KindEvent {
		return e
	}
	var scope struct {
		ConversationID string `json:"conversation_id"`
	}
	_ = json.Unmarshal(e.Payload, &scope)
	e.ConversationID = scope.ConversationID
	switch e.Event {
	case EventSystemReady:
		e.Stream = "system"
	case EventConversationStatus, "user.presence.updated":
		e.Stream = "ephemeral"
	case "user.profile.updated", EventTopicCreated, EventTopicArchived, EventTopicClosed:
		e.Stream = "entity"
	default:
		e.Stream = "personal_state"
	}
	return e
}

type ErrorPayload struct {
	Code              string `json:"code"`
	Message           string `json:"message"`
	RetryAfterSeconds int    `json:"retry_after_seconds,omitempty"`
}

func NewEvent(event string, payload any) Envelope {
	return Envelope{
		V:       ProtocolVersion,
		Kind:    KindEvent,
		ID:      uuid.NewString(),
		Event:   event,
		Payload: mustMarshalPayload(payload),
	}
}

func NewCursorEvent(cursor int64, event string, payload any) Envelope {
	message := NewEvent(event, payload)
	message.Cursor = cursor
	return message
}

func NewResponse(replyTo string, payload any) Envelope {
	ok := true
	return Envelope{
		V:       ProtocolVersion,
		Kind:    KindResponse,
		ID:      uuid.NewString(),
		ReplyTo: replyTo,
		OK:      &ok,
		Payload: mustMarshalPayload(payload),
	}
}

func NewErrorResponse(replyTo string, code string, message string) Envelope {
	ok := false
	return Envelope{
		V:       ProtocolVersion,
		Kind:    KindResponse,
		ID:      uuid.NewString(),
		ReplyTo: replyTo,
		OK:      &ok,
		Error: &ErrorPayload{
			Code:    code,
			Message: message,
		},
	}
}

func mustMarshalPayload(payload any) json.RawMessage {
	if payload == nil {
		return nil
	}

	content, err := json.Marshal(payload)
	if err != nil {
		panic(err)
	}

	return content
}
