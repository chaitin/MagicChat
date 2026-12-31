package mobilepush

import (
	"app/internal/store"
	"context"
	"encoding/json"
	"errors"

	"gorm.io/gorm"
)

// Eligibility is delivered by the resource service. This process only validates
// the local login/installation, expiry and committed cancellation metadata.
func (s *Service) remoteRTCEligible(ctx context.Context, n store.RTCNotification, g store.UserPushGrant) (bool, error) {
	now := s.now().UTC()
	if !n.ExpiresAt.After(now) || g.Status != GrantStatusActive || !g.ExpiresAt.After(now) {
		return false, nil
	}
	db := s.db.WithContext(ctx)
	var count int64
	if err := db.Model(&store.UserSession{}).Joins("JOIN users ON users.id=user_sessions.user_id").Where("user_sessions.id=? AND user_sessions.user_id=? AND users.status='active' AND (user_sessions.expires_at>? OR (user_sessions.refresh_expires_at>? AND user_sessions.refresh_absolute_expires_at>?))", g.SessionID, n.UserID, now, now, now).Count(&count).Error; err != nil || count == 0 {
		return false, err
	}
	var invitation store.RTCIntegrationInvitation
	if err := db.First(&invitation, "invitation_id=? AND session_id=? AND user_id=?", n.InvitationID, n.SessionID, n.UserID).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return false, nil
		}
		return false, err
	}
	if n.Event == "rtc.invitation.cancelled" {
		return invitation.Status != "pending" || !invitation.ExpiresAt.After(now), nil
	}
	if invitation.Status != "pending" || !invitation.ExpiresAt.After(now) || !invitation.Deliverable {
		return false, nil
	}
	device := g.RTCDeviceID
	if device == "" {
		device = g.InstallationID
	}
	var disabled []string
	if len(invitation.DisabledDevices) > 0 {
		if err := json.Unmarshal(invitation.DisabledDevices, &disabled); err != nil {
			return false, err
		}
	}
	for _, id := range disabled {
		if id == device {
			return false, nil
		}
	}
	return true, nil
}
