package directmessagepolicy

import (
	"errors"

	"app/internal/store"

	"gorm.io/gorm"
)

var (
	ErrRecipientUnavailable = errors.New("direct message recipient unavailable")
)

type Policy struct{}

func New() *Policy { return &Policy{} }
func (p *Policy) Require(db *gorm.DB, senderUserID, recipientUserID string) error {
	if p == nil {
		return nil
	}
	var blocked int64
	if err := db.Model(&store.UserBlock{}).
		Where("blocker_user_id = ? AND blocked_user_id = ?", recipientUserID, senderUserID).
		Count(&blocked).Error; err != nil {
		return err
	}
	if blocked > 0 {
		return ErrRecipientUnavailable
	}
	return nil
}
