package store

import "time"

type Sticker struct {
	ID                 string `gorm:"type:uuid;primaryKey"`
	Name               string `gorm:"size:32;not null"`
	ObjectKey          string `gorm:"not null;uniqueIndex"`
	ThumbnailObjectKey *string
	CreatedAt          time.Time
}

type UserSticker struct {
	UserID    string `gorm:"type:uuid;primaryKey"`
	StickerID string `gorm:"size:64;primaryKey"`
	CreatedAt time.Time
}
