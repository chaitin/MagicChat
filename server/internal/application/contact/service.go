package contact

import (
	"context"
	"strings"

	"app/internal/config"

	"gorm.io/gorm"
)

type Dependencies struct {
	DB             *gorm.DB
	Apps           config.AppsConfig
	UserPresence   UserPresencePort
	AppPresence    AppPresencePort
	NicknamePolicy UserNicknamePolicy
}

type Service struct {
	db             *gorm.DB
	apps           config.AppsConfig
	userPresence   UserPresencePort
	appPresence    AppPresencePort
	nicknamePolicy UserNicknamePolicy
}

func NewService(deps Dependencies) *Service {
	return &Service{
		db: deps.DB, apps: deps.Apps,
		userPresence: deps.UserPresence, appPresence: deps.AppPresence,
		nicknamePolicy: deps.NicknamePolicy,
	}
}

func normalizeKeyword(keyword string) string {
	return strings.ToLower(strings.TrimSpace(keyword))
}

func (s *Service) userNicknameEditingAllowed(ctx context.Context) (bool, error) {
	if s.nicknamePolicy == nil {
		return true, nil
	}
	return s.nicknamePolicy.UserNicknameEditingAllowed(ctx)
}

var _ ClientService = (*Service)(nil)
var _ AppService = (*Service)(nil)
