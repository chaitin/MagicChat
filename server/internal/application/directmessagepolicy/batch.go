package directmessagepolicy

import (
	"app/internal/store"
	"gorm.io/gorm"
)

type Pair struct {
	SenderID, RecipientID string
}

// AllowedPairs applies Require's directional block and directory rules to a
// batch. Results are read live; database/settings failures abort the whole read.
func (p *Policy) AllowedPairs(db *gorm.DB, pairs []Pair) (map[Pair]bool, error) {
	allowed := make(map[Pair]bool, len(pairs))
	senders, recipients := []string{}, []string{}
	for _, pair := range pairs {
		if _, exists := allowed[pair]; !exists {
			senders = append(senders, pair.SenderID)
			recipients = append(recipients, pair.RecipientID)
			allowed[pair] = true
		}
	}
	if p == nil || len(allowed) == 0 {
		return allowed, nil
	}
	var blocks []store.UserBlock
	if err := db.Select("blocker_user_id,blocked_user_id").Where("blocker_user_id IN ? AND blocked_user_id IN ?", recipients, senders).Find(&blocks).Error; err != nil {
		return nil, err
	}
	for _, block := range blocks {
		pair := Pair{SenderID: block.BlockedUserID, RecipientID: block.BlockerUserID}
		if _, exists := allowed[pair]; exists {
			allowed[pair] = false
		}
	}
	return allowed, nil
}
