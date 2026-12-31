package rtcintegration

import "time"

type Session struct {
	Targeted       bool       `json:"targeted"`
	ID             string     `json:"id"`
	ConversationID string     `json:"conversation_id"`
	Kind           string     `json:"kind"`
	MediaMode      string     `json:"media_mode"`
	CreatedBy      string     `json:"created_by"`
	Status         string     `json:"status"`
	Version        int64      `json:"version"`
	Locked         bool       `json:"locked"`
	CreatedAt      time.Time  `json:"created_at"`
	StartedAt      *time.Time `json:"started_at"`
	EndedAt        *time.Time `json:"ended_at"`
	Deadline       *time.Time `json:"deadline"`
	EndReason      string     `json:"end_reason"`
}

type Target struct {
	Type           string `json:"type"`
	ID             string `json:"id"`
	ConversationID string `json:"conversation_id"`
}
type Invitation struct {
	ID        string    `json:"id"`
	SessionID string    `json:"session_id"`
	InviterID string    `json:"inviter_id"`
	UserID    string    `json:"user_id"`
	Status    string    `json:"status"`
	ExpiresAt time.Time `json:"expires_at"`
}
