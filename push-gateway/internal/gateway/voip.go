package gateway

import (
	"context"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"push-gateway/internal/model"
	"push-gateway/internal/provider"
	"strings"
)

// Empty token revokes only VoIP. Installation management authentication and the
// installation's environment also apply to this secondary credential.
func (s *Service) UpdateVoIPToken(ctx context.Context, id, management, token string) error {
	id, err := normalizeID(id)
	if err != nil {
		return err
	}
	token = strings.ToLower(strings.TrimSpace(token))
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		installation, err := loadInstallationForManagement(tx, id, management)
		if err != nil {
			return err
		}
		if installation.Provider != "apns" || installation.Platform != "ios" {
			return newFailure("invalid_request", "VoIP 仅支持 iOS APNs 安装")
		}
		if token == "" {
			return tx.Where("installation_id = ? AND token_kind = 'voip' AND environment = ?", id, installation.Environment).Delete(&model.InstallationToken{}).Error
		}
		p, ok := s.providers["apns"]
		if !ok {
			return newFailure("unsupported_provider", "APNs 当前不可用")
		}
		if err := p.ValidateRegistration(provider.Registration{Token: token, Platform: "ios", Environment: installation.Environment}); err != nil {
			return newFailure("invalid_request", "VoIP Token 格式错误")
		}
		if err := lockProviderToken(tx, providerTokenLockKey("apns_voip", installation.Environment, token)); err != nil {
			return err
		}
		// Reinstallation can transfer this token without revoking the old alert grant.
		if err := tx.Where("token_kind = 'voip' AND environment = ? AND provider_token = ? AND installation_id <> ?", installation.Environment, token, id).Delete(&model.InstallationToken{}).Error; err != nil {
			return err
		}
		value := model.InstallationToken{InstallationID: id, TokenKind: "voip", Environment: installation.Environment, ProviderToken: token, UpdatedAt: s.now().UTC()}
		return tx.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "installation_id"}, {Name: "token_kind"}, {Name: "environment"}}, DoUpdates: clause.AssignmentColumns([]string{"provider_token", "updated_at"})}).Create(&value).Error
	})
}

func (s *Service) disableVoIPToken(ctx context.Context, job model.Job, code string) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		owned := tx.Model(&model.Job{}).Where("id = ? AND status = ? AND lock_token = ?", job.ID, model.JobStatusSending, job.LockToken).Updates(map[string]any{"status": model.JobStatusFailed, "locked_at": nil, "lock_token": "", "last_error_code": safeErrorCode(code), "updated_at": s.now().UTC()})
		if owned.Error != nil || owned.RowsAffected != 1 {
			return owned.Error
		}
		return tx.Where("installation_id = ? AND token_kind = 'voip' AND environment = ? AND provider_token = ?", job.Grant.InstallationID, job.Grant.Installation.Environment, job.Grant.Installation.ProviderToken).Delete(&model.InstallationToken{}).Error
	})
}
