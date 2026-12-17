package clientsync

import (
	"context"

	"app/internal/application/app"
	"app/internal/store"
	"gorm.io/gorm"
)

type ContactDirectory struct {
	DirectoryMode  string   `json:"directory_mode"`
	UserIDs        []string `json:"user_ids"`
	JoinedGroupIDs []string `json:"joined_group_ids"`
	PublicGroupIDs []string `json:"public_group_ids"`
	AppIDs         []string `json:"app_ids"`
	OwnedAppIDs    []string `json:"owned_app_ids"`
}

// 五个集合来自同一读视图。只查询 ID，不展开群名单和在线状态。
func (s *Service) Contacts(ctx context.Context, userID string) (ContactDirectory, error) {
	out := ContactDirectory{UserIDs: []string{}, JoinedGroupIDs: []string{}, PublicGroupIDs: []string{}, AppIDs: []string{}, OwnedAppIDs: []string{}}
	err := s.Read(ctx, func(tx *gorm.DB) error {
		var settings store.AppSettings
		if err := tx.Select("contact_directory_mode").Where("id = ?", store.AppSettingsID).Find(&settings).Error; err != nil {
			return err
		}
		users := tx.Model(&store.User{}).Where("status = ?", store.UserStatusActive)
		out.DirectoryMode = store.ContactDirectoryModeOrganization
		if settings.ContactDirectoryMode == store.ContactDirectoryModeFriends {
			out.DirectoryMode = store.ContactDirectoryModeFriends
			users = users.Where("id=? OR id IN (SELECT user_id_low FROM user_friendships WHERE user_id_high=?) OR id IN (SELECT user_id_high FROM user_friendships WHERE user_id_low=?)", userID, userID, userID)
		}
		if err := users.Order("id").Pluck("id", &out.UserIDs).Error; err != nil {
			return err
		}
		groups := func() *gorm.DB {
			return tx.Model(&store.Conversation{}).Where("conversations.kind=? AND conversations.status=?", store.ConversationKindGroup, store.ConversationStatusActive)
		}
		if err := groups().Where("visibility=?", store.ConversationVisibilityPublic).Order("id").Pluck("id", &out.PublicGroupIDs).Error; err != nil {
			return err
		}
		if err := groups().Joins("JOIN conversation_members cm ON cm.conversation_id=conversations.id AND cm.member_type=? AND cm.member_id=? AND cm.left_at IS NULL", store.ConversationMemberTypeUser, userID).Order("conversations.id").Pluck("conversations.id", &out.JoinedGroupIDs).Error; err != nil {
			return err
		}
		var apps []struct {
			ID            string
			CreatorUserID *string
		}
		if err := app.ApplyUserAccessScope(tx.Model(&store.App{}), userID).Select("id,creator_user_id").Order("id").Find(&apps).Error; err != nil {
			return err
		}
		for _, a := range apps {
			out.AppIDs = append(out.AppIDs, a.ID)
			if a.CreatorUserID != nil && *a.CreatorUserID == userID {
				out.OwnedAppIDs = append(out.OwnedAppIDs, a.ID)
			}
		}
		return nil
	})
	return out, err
}
