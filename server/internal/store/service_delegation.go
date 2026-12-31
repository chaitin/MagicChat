package store

import "time"

// Configuration and private signing material are never serialized as API models.
type ServiceDelegationSettings struct {
	ID        int    `gorm:"primaryKey"`
	Version   int64  `gorm:"not null"`
	Payload   string `gorm:"type:text;not null" json:"-"`
	UpdatedAt time.Time
}

func (ServiceDelegationSettings) TableName() string { return "service_delegation_settings" }

type ServiceDelegationSenderKey struct {
	JKT                  string `gorm:"primaryKey;size:43"`
	OwnerInstance        string `gorm:"not null;index"`
	CredentialGeneration string `gorm:"not null"`
	Active               bool   `gorm:"not null"`
	CreatedAt            time.Time
	RetiredAt            *time.Time
}

func (ServiceDelegationSenderKey) TableName() string { return "service_delegation_sender_keys" }

type ServiceDelegationOrigin struct {
	ID                   string    `gorm:"primaryKey"`
	SourceInstance       string    `gorm:"not null;uniqueIndex:delegation_origin_grant"`
	GrantID              string    `gorm:"not null;uniqueIndex:delegation_origin_grant"`
	SourceClientID       string    `gorm:"not null"`
	Subject              string    `gorm:"not null"`
	ParentID             string    `gorm:"not null;index"`
	SourceGeneration     int64     `gorm:"not null"`
	CredentialGeneration string    `gorm:"not null"`
	ActivationGeneration string    `gorm:"not null"`
	ExpiresAt            time.Time `gorm:"not null;index"`
}

func (ServiceDelegationOrigin) TableName() string { return "service_delegation_origins" }

type ServiceDelegationTarget struct {
	ID                   string `gorm:"primaryKey"`
	OriginID             string `gorm:"not null;uniqueIndex:delegation_target_origin"`
	TargetInstance       string `gorm:"not null;uniqueIndex:delegation_target_origin;index"`
	TargetClientID       string `gorm:"not null"`
	Audience             string `gorm:"not null"`
	SID                  string `gorm:"column:sid;not null;uniqueIndex"`
	Scopes               string `gorm:"not null"`
	IdentityContext      string `gorm:"not null"`
	ApprovalSource       string `gorm:"not null"`
	PolicyVersion        int64  `gorm:"not null"`
	ResourceGeneration   string `gorm:"not null"`
	PolicyGeneration     string `gorm:"not null"`
	CredentialGeneration string `gorm:"not null"`
	Revoked              bool   `gorm:"not null"`
}

func (ServiceDelegationTarget) TableName() string { return "service_delegation_targets" }

type ServiceDelegationToken struct {
	JTI       string    `gorm:"primaryKey"`
	TargetID  string    `gorm:"not null;index"`
	Scopes    string    `gorm:"not null"`
	JKT       string    `gorm:"not null"`
	IssuedAt  time.Time `gorm:"not null"`
	ExpiresAt time.Time `gorm:"not null;index"`
	Revoked   bool      `gorm:"not null"`
}

func (ServiceDelegationToken) TableName() string { return "service_delegation_tokens" }

type ServiceDelegationProofReplay struct {
	Purpose   string    `gorm:"primaryKey"`
	JKT       string    `gorm:"primaryKey"`
	JTI       string    `gorm:"primaryKey"`
	CreatedAt time.Time `gorm:"not null"`
	ExpiresAt time.Time `gorm:"not null;index"`
}

func (ServiceDelegationProofReplay) TableName() string { return "service_delegation_proof_replays" }
