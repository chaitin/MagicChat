package httpserver

import (
	"context"
	"time"

	"app/internal/realtime"
)

const (
	userNicknamePolicyUpdatedEvent = "user.nickname.policy.updated"
)

type userNicknamePolicyUpdatedEventResponse struct {
	AllowUserNicknameEditing bool      `json:"allow_user_nickname_editing"`
	UpdatedAt                time.Time `json:"updated_at"`
}

func (s *Server) PublishUserNicknamePolicyUpdated(_ context.Context, allowUserNicknameEditing bool, updatedAt time.Time) {
	if s.appConnections != nil {
		s.appConnections.CloseAll()
	}
	s.realtime.Broadcast(realtime.NewEvent(userNicknamePolicyUpdatedEvent, userNicknamePolicyUpdatedEventResponse{
		AllowUserNicknameEditing: allowUserNicknameEditing,
		UpdatedAt:                updatedAt,
	}))
}
