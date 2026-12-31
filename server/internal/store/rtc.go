package store

import "time"

// RTCNotification is a durable business event. Delivery records bind each
// authorized installation separately and survive worker restarts.
type RTCNotification struct {
	ID           string `gorm:"type:uuid;primaryKey"`
	SessionID    string `gorm:"type:uuid;index"`
	InvitationID string `gorm:"type:uuid;index"`
	UserID       string `gorm:"type:uuid;index"`
	Event        string
	IsCall       bool
	CreatedAt    time.Time
	ExpiresAt    time.Time
}
type RTCNotificationDelivery struct {
	ID              string `gorm:"type:uuid;primaryKey"`
	NotificationID  string `gorm:"type:uuid;uniqueIndex:rtc_notification_grant,priority:1"`
	GrantID         string `gorm:"type:uuid;uniqueIndex:rtc_notification_grant,priority:2"`
	UserID          string `gorm:"type:uuid;index"`
	RouteHash       []byte `gorm:"uniqueIndex"`
	RouteCiphertext []byte
	Status          string `gorm:"index"`
	Attempts        int
	NextAttemptAt   time.Time `gorm:"index"`
	LockedAt        *time.Time
	LockToken       string
	LastErrorCode   string
	CreatedAt       time.Time
	UpdatedAt       time.Time
}
