package contact

import (
	"context"

	appapp "app/internal/application/app"
)

// 群成员按 ID 补齐机器人资料不要求个人使用授权，通讯录仍走 listApps。
func (s *Service) ResolveApps(ctx context.Context, appIDs []string) ([]App, error) {
	query := appapp.ApplyUsableScope(s.db.WithContext(ctx)).Where("apps.id IN ?", appIDs)
	return s.loadAppProfiles(query)
}

func (s *Service) ResolveDirectory(ctx context.Context, accountID string, appIDs, groupIDs []string) (ListResult, error) {
	db := s.db.WithContext(ctx)
	identity := Identity{ID: accountID, Type: IdentityTypeUser}
	apps, err := s.listApps(db, identity, "", appIDs)
	if err != nil {
		return ListResult{}, internalError(err)
	}
	groups, err := s.listGroups(db, identity, "", groupIDs)
	if err != nil {
		return ListResult{}, internalError(err)
	}
	return ListResult{Apps: apps, Groups: groups}, nil
}
