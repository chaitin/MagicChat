package contact

import (
	"context"
	"strings"

	"app/internal/store"
	"github.com/google/uuid"
)

type MeetingTargetQuery struct {
	AccountID, GroupID, Keyword, Kind string
	Offset, Limit                     int
}
type MeetingTarget struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Type string `json:"type"`
}
type MeetingTargetPage struct {
	Items      []MeetingTarget `json:"items"`
	NextOffset *int            `json:"next_offset"`
}
type MeetingMemberPage struct {
	UserIDs    []string `json:"user_ids"`
	NextOffset *int     `json:"next_offset"`
}

func meetingPageBounds(cmd MeetingTargetQuery) (int, error) {
	if cmd.AccountID == "" || cmd.Offset < 0 || cmd.Offset > 100000 || cmd.Limit < 0 || cmd.Limit > 50 || len(cmd.Keyword) > 256 {
		return 0, invalidError("分页参数不正确", nil)
	}
	if cmd.Limit == 0 {
		return 20, nil
	}
	return cmd.Limit, nil
}

// Both branches stay scoped in SQL. Only one bounded page reaches the client.
func (s *Service) ListMeetingTargets(ctx context.Context, cmd MeetingTargetQuery) (MeetingTargetPage, error) {
	limit, err := meetingPageBounds(cmd)
	if err != nil {
		return MeetingTargetPage{}, err
	}
	if cmd.Kind != "" && cmd.Kind != "all" && cmd.Kind != "group" && cmd.Kind != "user" {
		return MeetingTargetPage{}, invalidError("对象类型不正确", nil)
	}
	db := s.db.WithContext(ctx)
	groups := db.Model(&store.Conversation{}).Select("id, name, 'group' AS type").
		Where("kind = ? AND status = ?", store.ConversationKindGroup, store.ConversationStatusActive).
		Where("EXISTS (SELECT 1 FROM conversation_members cm WHERE cm.conversation_id = conversations.id AND cm.member_type = 'user' AND cm.member_id = ? AND cm.left_at IS NULL)", cmd.AccountID)
	users := db.Model(&store.User{}).Where("status = ? AND id <> ?", store.UserStatusActive, cmd.AccountID)
	allowNickname, err := s.userNicknameEditingAllowed(ctx)
	if err != nil {
		return MeetingTargetPage{}, internalError(err)
	}
	if allowNickname {
		users = users.Select("id, CASE WHEN nickname <> '' THEN nickname ELSE name END AS name, 'user' AS type")
	} else {
		users = users.Select("id, name, 'user' AS type")
	}
	if keyword := normalizeKeyword(cmd.Keyword); keyword != "" {
		// Treat SQL wildcard characters as literal search text.
		keyword = strings.NewReplacer("\\", "\\\\", "%", "\\%", "_", "\\_").Replace(keyword)
		like := "%" + keyword + "%"
		groups = groups.Where("LOWER(name) LIKE ? ESCAPE '\\'", like)
		if allowNickname {
			users = users.Where("LOWER(name) LIKE ? ESCAPE '\\' OR LOWER(nickname) LIKE ? ESCAPE '\\'", like, like)
		} else {
			users = users.Where("LOWER(name) LIKE ? ESCAPE '\\'", like)
		}
	}
	query := db.Table("(? UNION ALL ?) AS meeting_targets", groups, users)
	if cmd.Kind == "group" || cmd.Kind == "user" {
		query = query.Where("type = ?", cmd.Kind)
	}
	items := []MeetingTarget{}
	if err := query.Order("type ASC, LOWER(name) ASC, id ASC").Offset(cmd.Offset).Limit(limit + 1).Scan(&items).Error; err != nil {
		return MeetingTargetPage{}, internalError(err)
	}
	page := MeetingTargetPage{Items: items}
	if len(items) > limit {
		next := cmd.Offset + limit
		page.NextOffset = &next
		page.Items = items[:limit]
	}
	return page, nil
}

func (s *Service) ListMeetingMembers(ctx context.Context, cmd MeetingTargetQuery) (MeetingMemberPage, error) {
	limit, err := meetingPageBounds(cmd)
	if err != nil {
		return MeetingMemberPage{}, err
	}
	if _, err := uuid.Parse(cmd.GroupID); err != nil {
		return MeetingMemberPage{}, invalidError("群聊 ID 不正确", err)
	}
	db := s.db.WithContext(ctx)
	var count int64
	if err := db.Model(&store.Conversation{}).Where("id = ? AND kind = 'group' AND status = 'active'", cmd.GroupID).
		Where("EXISTS (SELECT 1 FROM conversation_members cm WHERE cm.conversation_id = conversations.id AND cm.member_type = 'user' AND cm.member_id = ? AND cm.left_at IS NULL)", cmd.AccountID).Count(&count).Error; err != nil {
		return MeetingMemberPage{}, internalError(err)
	}
	if count != 1 {
		return MeetingMemberPage{}, notFoundError("群聊不存在或无权访问")
	}
	ids := []string{}
	if err := db.Model(&store.User{}).Select("users.id").Joins("JOIN conversation_members cm ON cm.member_id = users.id AND cm.member_type = 'user'").
		Where("cm.conversation_id = ? AND cm.left_at IS NULL AND users.status = 'active' AND users.id <> ?", cmd.GroupID, cmd.AccountID).
		Order("users.id ASC").Offset(cmd.Offset).Limit(limit+1).Pluck("users.id", &ids).Error; err != nil {
		return MeetingMemberPage{}, internalError(err)
	}
	page := MeetingMemberPage{UserIDs: ids}
	if len(ids) > limit {
		next := cmd.Offset + limit
		page.NextOffset = &next
		page.UserIDs = ids[:limit]
	}
	return page, nil
}
