package rtcaccess

import (
	"app/internal/application/conversationaccess"
	"app/internal/application/directmessagepolicy"
	"app/internal/store"
	"errors"

	"gorm.io/gorm"
)

// ChatPolicy is the local MagicChat adapter. Meeting state and participant
// removal remain owned by the RTC service; this adapter supplies current chat
// relationships, parent login validity and account notification policy.
type ChatPolicy struct{ direct *directmessagepolicy.Policy }

func NewChatPolicy(direct *directmessagepolicy.Policy) *ChatPolicy {
	return &ChatPolicy{direct: direct}
}

func (s *ChatPolicy) Member(tx *gorm.DB, conversation, user string) (Conversation, Membership, error) {
	access, e := conversationaccess.Load(tx, conversation, false)
	if e != nil {
		return Conversation{}, Membership{}, e
	}
	if access.Conversation.Status != store.ConversationStatusActive || (access.Conversation.Kind != "direct" && access.Conversation.Kind != "group") {
		return Conversation{}, Membership{}, fail("forbidden", 403)
	}
	member, e := conversationaccess.RequireUserMember(tx, access, user)
	if e != nil {
		if errors.Is(e, gorm.ErrRecordNotFound) {
			return Conversation{}, Membership{}, fail("forbidden", 403)
		}
		return Conversation{}, Membership{}, e
	}
	var u store.User
	if e = tx.First(&u, "id = ? AND status = ?", user, store.UserStatusActive).Error; e != nil {
		if errors.Is(e, gorm.ErrRecordNotFound) {
			return Conversation{}, Membership{}, fail("forbidden", 403)
		}
		return Conversation{}, Membership{}, e
	}
	return Conversation{ID: access.Conversation.ID, Kind: access.Conversation.Kind}, Membership{Role: member.Role}, nil
}

func (s *ChatPolicy) CanRing(tx *gorm.DB, caller, recipient string) error {
	if err := s.direct.Require(tx, caller, recipient); err != nil {
		return fail("forbidden", 403)
	}
	return nil
}
func (s *ChatPolicy) Friends(tx *gorm.DB, caller, recipient string) (bool, error) {
	// The unified organization directory no longer has a separate friendship edge.
	var count int64
	err := tx.Model(&store.User{}).Where("id IN ? AND status = ?", []string{caller, recipient}, store.UserStatusActive).Count(&count).Error
	return count == 2, err
}

func (s *ChatPolicy) RequireDirect(tx *gorm.DB, caller, recipient string) error {
	return s.direct.Require(tx, caller, recipient)
}

func (s *ChatPolicy) MemberIDs(tx *gorm.DB, conversation string) ([]string, error) {
	ids := []string{}
	err := tx.Model(&store.ConversationMember{}).Where("conversation_id = ? AND member_type = 'user' AND left_at IS NULL", conversation).Pluck("member_id", &ids).Error
	return ids, err
}

func (s *ChatPolicy) ConversationActive(tx *gorm.DB, id string) (bool, error) {
	var conversation store.Conversation
	if err := tx.First(&conversation, "id = ?", id).Error; err != nil {
		return false, err
	}
	return conversation.Status == store.ConversationStatusActive, nil
}
