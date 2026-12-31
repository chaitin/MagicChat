package oidcprovider

import (
	"app/internal/store"
	"context"
	"encoding/json"

	"github.com/ory/fosite"
)

type NotificationCommand struct {
	ClientID, ActorID, ConversationID, TargetUserID, IdempotencyKey string
	MessageType                                                     string
	Body                                                            json.RawMessage
}
type NotificationResult struct {
	MessageID      string `json:"message_id"`
	ConversationID string `json:"conversation_id"`
	Created        bool   `json:"created"`
}

func (s *Service) notificationTarget(ctx context.Context, req fosite.AccessRequester, kind, id string) (bool, error) {
	db := s.Storage.db(ctx)
	actor := req.GetSession().GetSubject()
	if kind == "group" {
		var n int64
		if err := s.groupMember(db, actor, id).Count(&n).Error; err != nil || n == 0 {
			return false, err
		}
		return true, nil
	}
	var n int64
	if err := s.directoryUsers(db, actor).Where("users.id = ?", id).Count(&n).Error; err != nil || n == 0 {
		return false, err
	}
	// Respect the same friendship/recipient-block boundary as user notifications.
	var blocks int64
	if err := db.Model(&store.UserBlock{}).Where("(blocker_user_id = ? AND blocked_user_id = ?) OR (blocker_user_id = ? AND blocked_user_id = ?)", id, actor, actor, id).Count(&blocks).Error; err != nil {
		return false, err
	}
	return blocks == 0, nil
}
