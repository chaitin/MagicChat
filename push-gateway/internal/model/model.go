package model

import "time"

const (
	InstallationStatusActive   = "active"
	InstallationStatusDisabled = "disabled"

	GrantStatusActive  = "active"
	GrantStatusRevoked = "revoked"
	GrantStatusExpired = "expired"

	JobStatusQueued   = "queued"
	JobStatusSending  = "sending"
	JobStatusRetry    = "retry"
	JobStatusAccepted = "accepted"
	JobStatusFailed   = "failed"
	JobStatusExpired  = "expired"

	ServerStatusActive   = "active"
	ServerStatusDisabled = "disabled"
)

type RateLimit struct {
	Scope       string    `gorm:"primaryKey"`
	KeyHash     []byte    `gorm:"primaryKey"`
	WindowStart time.Time `gorm:"primaryKey"`
	Count       int64     `gorm:"not null"`
	UpdatedAt   time.Time `gorm:"not null;index"`
}

func (RateLimit) TableName() string { return "push_rate_limits" }

type Installation struct {
	ID                  string    `gorm:"type:uuid;primaryKey"`
	Provider            string    `gorm:"not null;uniqueIndex:push_installations_provider_token_unique,priority:1"`
	ProviderToken       string    `gorm:"not null;uniqueIndex:push_installations_provider_token_unique,priority:3"`
	Platform            string    `gorm:"not null"`
	Environment         string    `gorm:"not null;uniqueIndex:push_installations_provider_token_unique,priority:2"`
	AppVersion          string    `gorm:"not null"`
	ManagementTokenHash []byte    `gorm:"not null"`
	Status              string    `gorm:"not null"`
	LastSeenAt          time.Time `gorm:"not null"`
	CreatedAt           time.Time `gorm:"not null"`
	UpdatedAt           time.Time `gorm:"not null;index:push_installations_retention_index"`
}

func (Installation) TableName() string { return "push_installations" }

// Alert credentials remain on Installation for backwards compatibility.
// VoIP credentials have an independent lifetime and never replace alert APNs.
type InstallationToken struct {
	InstallationID string    `gorm:"type:uuid;primaryKey"`
	TokenKind      string    `gorm:"primaryKey"`
	Environment    string    `gorm:"primaryKey"`
	ProviderToken  string    `gorm:"not null"`
	UpdatedAt      time.Time `gorm:"not null"`
}

func (InstallationToken) TableName() string { return "push_installation_tokens" }

type Grant struct {
	ID             string       `gorm:"type:uuid;primaryKey"`
	InstallationID string       `gorm:"type:uuid;not null;index"`
	Installation   Installation `gorm:"constraint:OnDelete:CASCADE;"`
	SendTokenHash  []byte       `gorm:"not null"`
	Status         string       `gorm:"not null;index:push_grants_retention_index,priority:1"`
	ExpiresAt      time.Time    `gorm:"not null"`
	LastUsedAt     *time.Time
	CreatedAt      time.Time `gorm:"not null"`
	UpdatedAt      time.Time `gorm:"not null;index:push_grants_retention_index,priority:2"`
	RevokedAt      *time.Time
}

func (Grant) TableName() string { return "push_grants" }

type Job struct {
	TokenKind         string    `gorm:"not null;default:alert"`
	CallUUID          string    `gorm:"not null;default:''"`
	CallExpiresAt     int64     `gorm:"not null;default:0"`
	EventID           string    `gorm:"not null;default:''"`
	ID                string    `gorm:"type:uuid;primaryKey"`
	GrantID           string    `gorm:"type:uuid;not null;uniqueIndex:push_jobs_grant_idempotency_unique,priority:1"`
	Grant             Grant     `gorm:"constraint:OnDelete:CASCADE;"`
	IdempotencyKey    string    `gorm:"not null;uniqueIndex:push_jobs_grant_idempotency_unique,priority:2"`
	EventType         string    `gorm:"not null"`
	RouteToken        string    `gorm:"not null"`
	CollapseKey       string    `gorm:"not null"`
	Status            string    `gorm:"not null;index:push_jobs_dispatch_index,priority:1"`
	Attempts          int       `gorm:"not null"`
	NextAttemptAt     time.Time `gorm:"not null;index:push_jobs_dispatch_index,priority:2"`
	ExpiresAt         time.Time `gorm:"not null"`
	LockedAt          *time.Time
	LockToken         string    `gorm:"not null"`
	ProviderRequestID string    `gorm:"not null"`
	ProviderMessageID string    `gorm:"not null"`
	LastErrorCode     string    `gorm:"not null"`
	CreatedAt         time.Time `gorm:"not null;index:push_jobs_dispatch_index,priority:3"`
	UpdatedAt         time.Time `gorm:"not null"`
	ServerID          *string   `gorm:"type:uuid;index:push_jobs_server_created_index,priority:1"`
	Server            *Server   `gorm:"constraint:OnDelete:RESTRICT;"`
	QuotaDate         *string   `gorm:"type:date"`
}

func (Job) TableName() string { return "push_jobs" }

type Server struct {
	ID         string    `gorm:"type:uuid;primaryKey"`
	Name       string    `gorm:"not null"`
	ServerKey  string    `gorm:"not null;uniqueIndex"`
	Status     string    `gorm:"not null"`
	DailyQuota int64     `gorm:"not null"`
	Revision   int64     `gorm:"not null"`
	CreatedAt  time.Time `gorm:"not null"`
	UpdatedAt  time.Time `gorm:"not null"`
}

func (Server) TableName() string { return "push_servers" }

type ServerDailyUsage struct {
	ServerID      string    `gorm:"type:uuid;primaryKey"`
	UsageDate     string    `gorm:"type:date;primaryKey"`
	AcceptedCount int64     `gorm:"not null"`
	UpdatedAt     time.Time `gorm:"not null"`
}

func (ServerDailyUsage) TableName() string { return "push_server_daily_usage" }

type AdminSession struct {
	ID            string    `gorm:"type:uuid;primaryKey"`
	TokenHash     []byte    `gorm:"not null;uniqueIndex"`
	CSRFTokenHash []byte    `gorm:"not null"`
	ExpiresAt     time.Time `gorm:"not null;index"`
	CreatedAt     time.Time `gorm:"not null"`
	UpdatedAt     time.Time `gorm:"not null"`
}

func (AdminSession) TableName() string { return "push_admin_sessions" }

type AdminAuditEvent struct {
	ID        string    `gorm:"type:uuid;primaryKey"`
	Action    string    `gorm:"not null"`
	ServerID  *string   `gorm:"type:uuid"`
	RequestID string    `gorm:"not null"`
	CreatedAt time.Time `gorm:"not null;index"`
}

func (AdminAuditEvent) TableName() string { return "push_admin_audit_events" }
