package rtcaccess

import (
	"app/internal/store"

	"gorm.io/gorm"
)

func (s *ChatPolicy) ConversationRoles(tx *gorm.DB, user string, conversationIDs []string) (map[string]string, error) {
	var access []struct {
		ConversationID string
		MemberRole     string
	}
	if err := tx.Table("conversations c").Select("c.id AS conversation_id, cm.role AS member_role").
		Joins("JOIN conversation_members cm ON cm.conversation_id = c.id AND cm.member_type = 'user' AND cm.member_id = ? AND cm.left_at IS NULL", user).
		Joins("JOIN users u ON u.id = cm.member_id AND u.status = ?", store.UserStatusActive).
		Where("c.id IN ? AND c.status = ? AND c.kind IN ?", conversationIDs, store.ConversationStatusActive, []string{"direct", "group"}).Find(&access).Error; err != nil {
		return nil, err
	}
	roles := make(map[string]string, len(access))
	for _, row := range access {
		roles[row.ConversationID] = row.MemberRole
	}
	return roles, nil
}
func (s *ChatPolicy) ConversationMembers(tx *gorm.DB, conversationIDs []string) (map[string][]Member, error) {
	var members []struct {
		ConversationID string
		UserID         string
		Name           string
		Avatar         string
	}
	if err := tx.Model(&store.ConversationMember{}).
		Select("conversation_members.conversation_id, users.id AS user_id, CASE WHEN users.nickname <> '' THEN users.nickname ELSE users.name END AS name, users.avatar").
		Joins("JOIN users ON users.id = conversation_members.member_id").
		Where("conversation_members.conversation_id IN ? AND conversation_members.member_type = 'user' AND conversation_members.left_at IS NULL", conversationIDs).Find(&members).Error; err != nil {
		return nil, err
	}
	membersByConversation := map[string][]Member{}
	for _, member := range members {
		membersByConversation[member.ConversationID] = append(membersByConversation[member.ConversationID], Member{UserID: member.UserID, Name: member.Name, Avatar: member.Avatar})
	}
	return membersByConversation, nil
}
