package entitysync

import (
	"context"
	"database/sql"
	"time"

	appapp "app/internal/application/app"
	"app/internal/application/contact"
	"app/internal/store"

	"gorm.io/gorm"
)

type VersionedID struct {
	ID      string `json:"id"`
	Version *int64 `json:"version,omitempty"`
}

type CompactGroup struct {
	Basic         bool                           `json:"basic,omitempty"`
	MemberCount   *int64                         `json:"member_count,omitempty"`
	ID            string                         `json:"id"`
	Name          string                         `json:"name"`
	Avatar        string                         `json:"avatar"`
	Visibility    string                         `json:"visibility"`
	Announcement  string                         `json:"announcement,omitempty"`
	PostingPolicy string                         `json:"posting_policy,omitempty"`
	Version       int64                          `json:"version"`
	Members       map[string]map[string][]string `json:"members,omitempty"`
}

type Resolution struct {
	Versions  map[string]int64
	Unchanged []string
	Removed   []string
}

type profileBatch struct {
	Resolution
	ids     []string
	pending map[string]*int64
}

// 版本、访问范围和快照必须来自同一个读视图。
func (s *Service) readProfiles(ctx context.Context, kind string, items []VersionedID, load func(*gorm.DB, *profileBatch) error) (Resolution, error) {
	batch := profileBatch{
		Resolution: Resolution{Versions: make(map[string]int64, len(items)), Unchanged: []string{}, Removed: []string{}},
		ids:        make([]string, 0, len(items)), pending: make(map[string]*int64, len(items)),
	}
	for _, item := range items {
		batch.ids = append(batch.ids, item.ID)
		batch.pending[item.ID] = item.Version
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		versions, err := Revisions(tx, batch.ids)
		if err != nil {
			return err
		}
		for _, id := range batch.ids {
			batch.Versions[id] = versions[kind+":"+id]
		}
		if err := load(tx, &batch); err != nil {
			return err
		}
		for _, id := range batch.ids {
			if _, missing := batch.pending[id]; missing {
				batch.Removed = append(batch.Removed, id)
				delete(batch.Versions, id)
			}
		}
		return nil
	}, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	return batch.Resolution, err
}

// 仅对已确认可见的记录调用。公开群目录资料不能验证曾经缓存的完整成员名单。
func (b *profileBatch) needsSnapshot(id string, reusable bool) bool {
	version, ok := b.pending[id]
	if !ok {
		return false
	}
	delete(b.pending, id)
	if reusable && version != nil && *version == b.Versions[id] {
		b.Unchanged = append(b.Unchanged, id)
		return false
	}
	return true
}

func (b *profileBatch) changedIDs(scope *gorm.DB) ([]string, error) {
	var visible []string
	if err := scope.Where("id IN ?", b.ids).Pluck("id", &visible).Error; err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(visible))
	for _, id := range visible {
		if b.needsSnapshot(id, true) {
			ids = append(ids, id)
		}
	}
	return ids, nil
}

func (s *Service) ResolveUsers(ctx context.Context, items []VersionedID) ([]contact.User, Resolution, error) {
	var users []contact.User
	result, err := s.readProfiles(ctx, "user", items, func(tx *gorm.DB, b *profileBatch) error {
		ids, err := b.changedIDs(tx.Model(&store.User{}).Where("status IN ?", []string{store.UserStatusActive, store.UserStatusDisabled}))
		if err != nil || len(ids) == 0 {
			return err
		}
		reader := contact.NewService(contact.Dependencies{DB: tx, UserPresence: s.userPresence})
		profiles, err := reader.ResolveUsers(ctx, contact.ResolveUsersCommand{UserIDs: ids, IncludeDisabled: true})
		users = profiles.Users
		return err
	})
	return users, result, err
}

func (s *Service) ResolveApps(ctx context.Context, accountID string, items []VersionedID) ([]contact.App, Resolution, error) {
	var apps []contact.App
	result, err := s.readProfiles(ctx, "app", items, func(tx *gorm.DB, b *profileBatch) error {
		ids, err := b.changedIDs(appapp.ApplyUserAccessScope(tx.Model(&store.App{}), accountID))
		if err != nil || len(ids) == 0 {
			return err
		}
		reader := contact.NewService(contact.Dependencies{DB: tx, AppPresence: s.appPresence})
		apps, err = reader.ResolveApps(ctx, accountID, ids)
		return err
	})
	return apps, result, err
}

func (s *Service) ResolveGroups(ctx context.Context, accountID string, items []VersionedID) ([]*CompactGroup, Resolution, error) {
	return s.ResolveGroupProfiles(ctx, accountID, items, true)
}

func (s *Service) ResolveGroupProfiles(ctx context.Context, accountID string, items []VersionedID, includeMembers bool) ([]*CompactGroup, Resolution, error) {
	var groups []*CompactGroup
	var missing []string
	result, err := s.readProfiles(ctx, "group", items, func(tx *gorm.DB, b *profileBatch) error {
		type groupRow struct {
			ID, Name, Avatar, Visibility, Announcement, PostingPolicy string
			Joined                                                    bool
		}
		var rows []groupRow
		err := tx.Table("conversations c").Select("c.id,c.name,COALESCE(NULLIF(c.avatar,''),c.generated_avatar) AS avatar,c.visibility,c.announcement,c.posting_policy,(cm.member_id IS NOT NULL) AS joined").
			Joins("LEFT JOIN conversation_members cm ON cm.conversation_id=c.id AND cm.member_id=? AND cm.member_type='user' AND cm.left_at IS NULL", accountID).
			Where("c.id IN ? AND c.kind='group' AND c.status='active' AND (c.visibility='public' OR cm.member_id IS NOT NULL)", b.ids).Order("c.id").Scan(&rows).Error
		if err != nil {
			return err
		}
		var joined []string
		rosters := make(map[string]*CompactGroup)
		for _, row := range rows {
			if row.Avatar == "" {
				missing = append(missing, row.ID)
			}
			if !b.needsSnapshot(row.ID, row.Joined) {
				continue
			}
			group := &CompactGroup{ID: row.ID, Name: row.Name, Avatar: row.Avatar, Visibility: row.Visibility, Version: b.Versions[row.ID]}
			if row.Joined && !includeMembers {
				group.Basic = true
				group.MemberCount = new(int64)
				joined = append(joined, row.ID)
				rosters[row.ID] = group
			} else if row.Joined {
				group.Announcement, group.PostingPolicy = row.Announcement, row.PostingPolicy
				group.Members = map[string]map[string][]string{
					"user": {"owner": {}, "admin": {}, "member": {}},
					"app":  {"owner": {}, "admin": {}, "member": {}},
				}
				joined = append(joined, row.ID)
				rosters[row.ID] = group
			}
			groups = append(groups, group)
		}
		if len(joined) == 0 {
			return nil
		}
		if !includeMembers {
			var counts []struct {
				ConversationID string
				Total          int64
			}
			if err := tx.Model(&store.ConversationMember{}).Select("conversation_id, COUNT(*) AS total").Where("conversation_id IN ? AND member_type='user' AND left_at IS NULL", joined).Group("conversation_id").Scan(&counts).Error; err != nil {
				return err
			}
			for _, row := range counts {
				*rosters[row.ConversationID].MemberCount = row.Total
			}
			return nil
		}
		var members []store.ConversationMember
		if err := tx.Select("conversation_id,member_type,member_id,role").Where("conversation_id IN ? AND left_at IS NULL", joined).Order("conversation_id,joined_at,member_id").Find(&members).Error; err != nil {
			return err
		}
		for _, member := range members {
			roles := rosters[member.ConversationID].Members[member.MemberType]
			roles[member.Role] = append(roles[member.Role], member.MemberID)
		}
		return nil
	})
	// 保持资料快照只读，按需批量补齐旧群，不覆盖重试时间。
	if err == nil && len(missing) > 0 {
		if e := s.db.WithContext(ctx).Exec("UPDATE conversations SET avatar_next_generate_at=? WHERE id IN ? AND kind='group' AND status='active' AND avatar='' AND generated_avatar='' AND avatar_next_generate_at IS NULL", time.Now().UTC(), missing).Error; e != nil {
			s.db.Logger.Error(ctx, "schedule missing group avatars: %v", e)
		}
	}
	return groups, result, err
}
