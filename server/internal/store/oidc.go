package store

import "time"

// Payload contains sanitized provider requests, never bearer or refresh credentials.
type OIDCRecord struct {
	Kind        string    `gorm:"primaryKey;size:32"`
	Key         string    `gorm:"primaryKey;size:64"`
	ClientID    string    `gorm:"not null;index"`
	RequestID   string    `gorm:"index"`
	Subject     string    `gorm:"index"`
	ParentID    string    `gorm:"index"`
	Active      bool      `gorm:"not null"`
	ExpiresAt   time.Time `gorm:"not null;index"`
	AvailableAt time.Time `gorm:"not null;index"`
	Payload     string    `gorm:"type:text;not null"`
}
type OIDCClientLock struct {
	ID string `gorm:"primaryKey"`
}

func (OIDCRecord) TableName() string     { return "oidc_records" }
func (OIDCClientLock) TableName() string { return "oidc_client_locks" }

// OIDCSettings is server-owned configuration; Payload contains private key
// material and must never be serialized into an admin API response.
type OIDCSettings struct {
	ID        int       `gorm:"primaryKey"`
	Version   int64     `gorm:"not null"`
	Enabled   bool      `gorm:"not null"`
	Payload   string    `gorm:"type:text;not null" json:"-"`
	UpdatedAt time.Time `gorm:"not null"`
}

func (OIDCSettings) TableName() string { return "oidc_settings" }
