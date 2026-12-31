package store

import "time"

type DocumentOfficeContent struct {
	DocumentID        string  `gorm:"type:uuid;primaryKey"`
	CurrentRevisionID string  `gorm:"type:uuid;not null"`
	CurrentSessionID  *string `gorm:"type:uuid"`
}

type DocumentOfficeRevision struct {
	ID         string    `gorm:"type:uuid;primaryKey"`
	DocumentID string    `gorm:"type:uuid;not null;uniqueIndex:office_revision_number"`
	RevisionNo int64     `gorm:"not null;uniqueIndex:office_revision_number"`
	ObjectKey  string    `gorm:"not null"`
	SHA256     string    `gorm:"size:64;not null"`
	SizeBytes  int64     `gorm:"not null"`
	Source     string    `gorm:"not null"`
	CreatedAt  time.Time `gorm:"not null"`
}

type DocumentOfficeSession struct {
	ID                  string `gorm:"type:uuid;primaryKey"`
	DocumentID          string `gorm:"type:uuid;not null;index"`
	DocumentKey         string `gorm:"not null;uniqueIndex"`
	Generation          int64  `gorm:"not null"`
	ContentEpoch        int64  `gorm:"not null"`
	BaseRevisionID      string `gorm:"type:uuid;not null"`
	LastSavedRevisionID string `gorm:"type:uuid;not null"`
	State               string `gorm:"not null;index"`
	NextSaveSeq         int64  `gorm:"not null;default:0"`
	PublishedSaveSeq    int64  `gorm:"not null;default:0"`
	LastSavedAt         *time.Time
	LastError           string
	CreatedAt           time.Time
	UpdatedAt           time.Time
}

type DocumentOfficeParticipant struct {
	ID            string `gorm:"type:uuid;primaryKey"`
	SessionID     string `gorm:"type:uuid;not null;index"`
	UserID        string `gorm:"type:uuid;not null"`
	UserSessionID string `gorm:"type:uuid;not null"`
	ConnectionID  string `gorm:"not null"`
	RevokedAt     *time.Time
	CreatedAt     time.Time
}

type DocumentOfficeSaveRequest struct {
	ID         string `gorm:"type:uuid;primaryKey"`
	SessionID  string `gorm:"type:uuid;not null;uniqueIndex:office_save_sequence"`
	SaveSeq    int64  `gorm:"not null;uniqueIndex:office_save_sequence"`
	Source     string
	Status     string  `gorm:"not null;index"`
	RevisionID *string `gorm:"type:uuid"`
	LastError  string
	LeaseUntil *time.Time
	Attempts   int
	CreatedAt  time.Time
	UpdatedAt  time.Time
}

type DocumentOfficeCallback struct {
	ID         string `gorm:"type:uuid;primaryKey"`
	SessionID  string `gorm:"type:uuid;not null;uniqueIndex:office_callback_digest"`
	Digest     string `gorm:"size:64;not null;uniqueIndex:office_callback_digest"`
	Status     int
	State      string
	ObjectKey  string
	RevisionID *string `gorm:"type:uuid"`
	Payload    []byte  `gorm:"type:bytea"`
	LastError  string
	CreatedAt  time.Time
	UpdatedAt  time.Time
}

type DocumentOfficeIdempotency struct {
	ID          string `gorm:"primaryKey"`
	RequestHash string `gorm:"not null"`
	ResultID    string `gorm:"type:uuid;not null"`
	CreatedAt   time.Time
}

type DocumentMigration struct {
	ID                string `gorm:"type:uuid;primaryKey"`
	DocumentID        string `gorm:"type:uuid;not null;index"`
	SourceRevision    int64
	SourceHash        string
	ConverterVersion  string
	State             string `gorm:"not null"`
	Fence             int64
	LeaseUntil        *time.Time
	SourceEpoch       int64
	SourceState       []byte `gorm:"type:bytea"`
	SnapshotObjectKey string
	RevisionID        *string `gorm:"type:uuid"`
	Report            []byte  `gorm:"type:bytea"`
	LastError         string
	CreatedAt         time.Time
	UpdatedAt         time.Time
}
