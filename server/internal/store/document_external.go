package store

import "time"

type DocumentExternalBinding struct {
	DocumentID   string    `gorm:"type:uuid;primaryKey"`
	ServiceURL   string    `gorm:"not null"`
	RemoteKey    string    `gorm:"not null"`
	SourceSHA256 string    `gorm:"not null"`
	CreatedAt    time.Time `gorm:"not null"`
}

type DocumentExternalMigration struct {
	ID              string    `gorm:"type:uuid;primaryKey"`
	DocumentID      string    `gorm:"type:uuid;not null"`
	PreviousKey     string    `gorm:"not null"`
	CurrentKey      string    `gorm:"not null"`
	SourceSHA256    string    `gorm:"not null"`
	BackupObjectKey string    `gorm:"not null"`
	CreatedAt       time.Time `gorm:"not null"`
}
