package httpserver

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"app/internal/appconnection"
	"app/internal/realtime"
	"app/internal/store"

	"gorm.io/gorm"
)

const appEventReplayPageSize = 100

type appMessageCreatedPayload struct {
	Conversation appMessageConversationPayload `json:"conversation"`
	Message      appMessagePayload             `json:"message"`
	Sender       appMessageSenderPayload       `json:"sender"`
}

type appMessageConversationPayload struct {
	CreatedByAppID string `json:"created_by_app_id,omitempty"`
	ID             string `json:"id"`
	Name           string `json:"name"`
	Type           string `json:"type"`
}

type appMessagePayload struct {
	Body             json.RawMessage          `json:"body"`
	CreatedAt        time.Time                `json:"created_at"`
	DelegatedBy      *appMessageSenderPayload `json:"delegated_by,omitempty"`
	ID               string                   `json:"id"`
	ReplyToMessageID string                   `json:"reply_to_message_id,omitempty"`
	Seq              int64                    `json:"seq"`
	Sender           *appMessageSenderPayload `json:"sender,omitempty"`
	Summary          string                   `json:"summary"`
}

type appMessageSenderPayload struct {
	Email    string `json:"email,omitempty"`
	ID       string `json:"id"`
	Name     string `json:"name"`
	Nickname string `json:"nickname"`
	Type     string `json:"type"`
}

func (s *Server) replayAppEvents(ctx context.Context, appID string, conn *appconnection.Connection) (int64, error) {
	var ack store.AppEventAck
	lastAckedCursor := int64(0)
	err := s.db.WithContext(ctx).First(&ack, "app_id = ?", appID).Error
	if err == nil {
		lastAckedCursor = ack.LastAckedCursor
	} else if !errors.Is(err, gorm.ErrRecordNotFound) {
		return 0, err
	}
	var through int64
	if err := s.db.WithContext(ctx).Model(&store.AppEventOutbox{}).Where("app_id=?", appID).Select("COALESCE(MAX(id),0)").Scan(&through).Error; err != nil {
		return 0, err
	}
	return s.enqueueAppOutbox(ctx, appID, conn, lastAckedCursor, through, true)
}

// Post-commit callbacks can arrive out of order. Read the durable interval
// instead of sending the callback's payload and skipping earlier transactions.
func (s *Server) deliverThrough(ctx context.Context, appID string, through int64) {
	for _, conn := range s.appConnections.AppConnections(appID) {
		err := conn.SyncOutbox(func(after int64) (int64, error) {
			return s.enqueueAppOutbox(ctx, appID, conn, after, through, false)
		})
		if err != nil {
			s.db.Logger.Warn(ctx, "deliver application outbox: %v", err)
		}
	}
}

func (s *Server) enqueueAppOutbox(ctx context.Context, appID string, conn *appconnection.Connection, nextCursor, through int64, replay bool) (int64, error) {
	for nextCursor < through {
		var events []store.AppEventOutbox
		if err := s.db.WithContext(ctx).
			Where("app_id = ? AND id > ? AND id <= ?", appID, nextCursor, through).
			Order("id ASC").
			Limit(appEventReplayPageSize).
			Find(&events).Error; err != nil {
			return nextCursor, err
		}
		for _, event := range events {
			if err := s.withAppEventPayload(ctx, event.Payload, func(payload json.RawMessage) error {
				frame := realtime.NewCursorEvent(event.ID, event.Event, payload)
				if replay && !conn.EnqueueReliable(frame) || !replay && !conn.Enqueue(frame) {
					return errors.New("app outbox enqueue failed")
				}
				return nil
			}); err != nil {
				return nextCursor, err
			}
		}
		if len(events) < appEventReplayPageSize {
			return through, nil
		}
		nextCursor = events[len(events)-1].ID
	}
	return nextCursor, nil
}

func (s *Server) withAppEventPayload(ctx context.Context, payload json.RawMessage, operation func(json.RawMessage) error) error {
	return s.settings.WithUserNicknameEditingPolicy(ctx, func(_ *gorm.DB, allowed bool) error {
		if allowed {
			return operation(payload)
		}
		masked, err := maskNicknameFields(payload)
		if err != nil {
			return err
		}
		return operation(masked)
	})
}

func maskNicknameFields(payload json.RawMessage) (json.RawMessage, error) {
	var value any
	if err := json.Unmarshal(payload, &value); err != nil {
		return nil, err
	}
	maskNicknameValue(value)
	return json.Marshal(value)
}

func maskNicknameValue(value any) {
	switch typed := value.(type) {
	case map[string]any:
		if identityType, _ := typed["type"].(string); identityType == store.MessageSenderTypeUser {
			if name, ok := typed["name"].(string); ok {
				if _, hasNickname := typed["nickname"]; hasNickname {
					typed["nickname"] = name
				}
			}
		}
		for _, child := range typed {
			maskNicknameValue(child)
		}
	case []any:
		for _, child := range typed {
			maskNicknameValue(child)
		}
	}
}
