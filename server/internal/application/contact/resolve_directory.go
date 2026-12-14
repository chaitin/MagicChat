package contact

import "context"

func (s *Service) ResolveApps(ctx context.Context, accountID string, appIDs []string) ([]App, error) {
	return s.listApps(s.db.WithContext(ctx), Identity{ID: accountID, Type: IdentityTypeUser}, "", appIDs)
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
