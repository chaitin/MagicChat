package store

import (
	"app/internal/uimessage"
	"encoding/json"
	"fmt"
	"gorm.io/gorm"
	"strings"
	"time"
)

// MessageUIChoiceVersion survives message cleanup and membership changes.
type MessageUIChoiceVersion struct {
	ConversationID string `gorm:"type:uuid;primaryKey"`
	UserID         string `gorm:"type:uuid;primaryKey"`
	Version        int64  `gorm:"not null;default:0;check:version >= 0 AND version <= 9007199254740991"`
}

func (MessageUIChoiceVersion) TableName() string { return "message_ui_choice_versions" }

type MessageUISearch struct {
	MessageID  string `gorm:"type:uuid;primaryKey"`
	SearchText string `gorm:"not null"`
}

func (MessageUISearch) TableName() string { return "message_ui_search" }

// uiSearchProjection returns only normalized public content. Bundles include the
// full UI text instead of the bundle's deliberately shortened preview.
func uiSearchProjection(raw json.RawMessage, depth int) (string, bool, error) {
	if depth > 5 {
		return "", false, fmt.Errorf("forward nesting exceeds limit")
	}
	var header struct {
		Type  string `json:"type"`
		Items []struct {
			Body    json.RawMessage `json:"body"`
			Summary string          `json:"summary"`
		} `json:"items"`
	}
	if err := json.Unmarshal(raw, &header); err != nil {
		return "", false, err
	}
	if header.Type == "ui" {
		body, err := uimessage.ParseStored(raw)
		if err != nil {
			return "", false, err
		}
		text, err := body.PublicText(true)
		return text, true, err
	}
	if header.Type != "forward_bundle" {
		return "", false, nil
	}
	var parts []string
	hasUI := false
	for _, item := range header.Items {
		text, found, err := uiSearchProjection(item.Body, depth+1)
		if err != nil {
			return "", false, err
		}
		if !found {
			text = item.Summary
		}
		parts = append(parts, text)
		hasUI = hasUI || found
	}
	return strings.Join(parts, "\n"), hasUI, nil
}

func indexUIMessageTx(tx *gorm.DB, message *Message) error {
	text, found, err := uiSearchProjection(message.Body, 0)
	if err != nil {
		return err
	}
	if !found {
		return nil
	}
	if err := tx.Create(&MessageUISearch{MessageID: message.ID, SearchText: text}).Error; err != nil {
		return err
	}
	ids := map[string]bool{}
	if err := collectUIAssetIDs(message.Body, 0, ids); err != nil {
		return err
	}
	for id := range ids {
		if err := tx.Create(&MessageUIAttachment{MessageID: message.ID, FileID: id}).Error; err != nil {
			return err
		}
	}
	return nil
}

// Successful identities deliberately have no message FK: revocation, retention
// and deletion must never make an old request ID executable again.
type AppUISendRequest struct {
	AppID          string    `gorm:"type:uuid;primaryKey"`
	RequestID      string    `gorm:"size:128;primaryKey"`
	Fingerprint    string    `gorm:"size:64;not null"`
	Status         string    `gorm:"size:16;not null"`
	LeaseID        string    `gorm:"size:36;not null;default:''"`
	LeaseUntil     time.Time `gorm:"not null"`
	ConversationID string    `gorm:"not null;default:''"`
	MessageID      string    `gorm:"not null;default:''"`
}

func (AppUISendRequest) TableName() string { return "app_ui_send_requests" }

type UIIngestBucket struct {
	Key       string    `gorm:"primaryKey"`
	Tokens    float64   `gorm:"not null"`
	Bytes     float64   `gorm:"not null"`
	UpdatedAt time.Time `gorm:"not null"`
}

func (UIIngestBucket) TableName() string { return "ui_ingest_buckets" }

type UIIngestLease struct {
	ID          string    `gorm:"type:uuid;primaryKey"`
	AppID       string    `gorm:"type:uuid;not null;index"`
	MemoryBytes int64     `gorm:"not null"`
	ExpiresAt   time.Time `gorm:"not null;index"`
}

func (UIIngestLease) TableName() string { return "ui_ingest_leases" }

type MessageUIAsset struct {
	FileID    string    `gorm:"type:uuid;primaryKey"`
	CreatedAt time.Time `gorm:"not null"`
}

func (MessageUIAsset) TableName() string { return "message_ui_assets" }

type MessageUIAttachment struct {
	MessageID string `gorm:"type:uuid;primaryKey"`
	FileID    string `gorm:"type:uuid;primaryKey;index"`
}

func (MessageUIAttachment) TableName() string { return "message_ui_attachments" }

func collectUIAssetIDs(raw json.RawMessage, depth int, ids map[string]bool) error {
	if depth > 5 {
		return fmt.Errorf("forward nesting exceeds limit")
	}
	var header struct {
		Type  string `json:"type"`
		Items []struct {
			Body json.RawMessage `json:"body"`
		} `json:"items"`
	}
	if err := json.Unmarshal(raw, &header); err != nil {
		return err
	}
	if header.Type == "ui" {
		body, err := uimessage.ParseStored(raw)
		if err != nil {
			return err
		}
		return body.Walk(func(b *uimessage.Block) error {
			if b.FileID != "" {
				ids[b.FileID] = true
			}
			if b.IconFileID != "" {
				ids[b.IconFileID] = true
			}
			return nil
		})
	}
	if header.Type == "forward_bundle" {
		for _, item := range header.Items {
			if err := collectUIAssetIDs(item.Body, depth+1, ids); err != nil {
				return err
			}
		}
	}
	return nil
}
