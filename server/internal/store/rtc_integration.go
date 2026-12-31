package store

import (
	"encoding/json"
	"time"
)

// Integration metadata records accepted chat destinations, not meeting state.
type RTCIntegrationTarget struct {
	IntegrationID  string `gorm:"primaryKey"`
	SessionID      string `gorm:"type:uuid;primaryKey"`
	ConversationID string `gorm:"type:uuid;primaryKey"`
	InviterID      string `gorm:"type:uuid"`
	TargetType     string
	TargetID       string `gorm:"type:uuid"`
	UpdatedAt      time.Time
}

type RTCIntegrationInbox struct {
	ID            string `gorm:"type:uuid;primaryKey"`
	IntegrationID string
	SessionID     string `gorm:"type:uuid;index"`
	Event         string
	Version       int64
	CreatedAt     time.Time
	ProcessedAt   time.Time
}

type RTCIntegrationInvitation struct {
	InvitationID    string `gorm:"type:uuid;primaryKey"`
	IntegrationID   string
	SessionID       string `gorm:"type:uuid;index"`
	UserID          string `gorm:"type:uuid"`
	InviterID       string `gorm:"type:uuid"`
	Deliverable     bool
	DeliveryVersion int64
	ConversationID  string `gorm:"type:uuid;default:null"`
	DisabledDevices []byte
	CallUUID        string `gorm:"type:uuid"`
	Version         int64
	Status          string
	ExpiresAt       time.Time
}

type RTCIntegrationTerminal struct {
	IntegrationID string `gorm:"primaryKey"`
	SessionID     string `gorm:"type:uuid;primaryKey"`
	Version       int64
	EndedAt       time.Time
}

// RTCIntegrationEvent is a committed broadcast stream. Each process reads it
// with its own cursor; it is not a shared delivery queue or notification job.
type RTCIntegrationEvent struct {
	Seq           int64  `gorm:"primaryKey;autoIncrement"`
	ID            string `gorm:"type:uuid;uniqueIndex"`
	IntegrationID string
	SessionID     string `gorm:"type:uuid"`
	Event         string
	Version       int64
	Payload       json.RawMessage `gorm:"type:jsonb"`
	CreatedAt     time.Time
}
