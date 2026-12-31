package mobilepush

import (
	"context"
	"encoding/hex"
	"errors"
	"time"

	"app/internal/store"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// RTC delivery does not inherit chat mute, desktop-presence delays or read
// markers. Its absolute deadline comes from the committed invitation.
func (s *Service) DispatchRTCBatch(ctx context.Context, limit int) (int, error) {
	if !s.enabled || !s.rtcEnabled || limit <= 0 {
		return 0, nil
	}
	if err := s.expandRTCNotifications(ctx, limit); err != nil {
		return 0, err
	}
	now := s.now().UTC()
	var jobs []store.RTCNotificationDelivery
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Model(&store.RTCNotificationDelivery{}).Where("status = 'sending' AND locked_at < ?", now.Add(-10*time.Second)).Updates(map[string]any{"status": "retry", "lock_token": "", "locked_at": nil, "next_attempt_at": now}).Error; err != nil {
			return err
		}
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE", Options: "SKIP LOCKED"}).Where("status IN ? AND next_attempt_at <= ?", []string{"queued", "retry"}, now).Order("CASE WHEN EXISTS (SELECT 1 FROM rtc_notifications rn WHERE rn.id=rtc_notification_deliveries.notification_id AND rn.event='rtc.invitation.cancelled') THEN 0 ELSE 1 END, created_at ASC,id ASC").Limit(limit).Find(&jobs).Error; err != nil {
			return err
		}
		for i := range jobs {
			jobs[i].Status = "sending"
			jobs[i].LockToken = uuid.NewString()
			jobs[i].LockedAt = &now
			jobs[i].Attempts++
			if err := tx.Save(&jobs[i]).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return 0, err
	}
	for _, job := range jobs {
		if err := s.dispatchRTC(ctx, job); err != nil {
			return 0, err
		}
	}
	return len(jobs), nil
}
func (s *Service) expandRTCNotifications(ctx context.Context, limit int) error {
	now := s.now().UTC()
	var notifications []store.RTCNotification
	if err := s.db.WithContext(ctx).Where(`expires_at > ? AND EXISTS (
        SELECT 1 FROM user_push_grants g
        WHERE g.user_id = rtc_notifications.user_id AND g.status = ? AND g.expires_at > ?
        AND (rtc_notifications.event <> 'rtc.invitation.cancelled' OR EXISTS (
            SELECT 1 FROM rtc_notification_deliveries created_delivery
            JOIN rtc_notifications created_notification ON created_notification.id = created_delivery.notification_id
            WHERE created_notification.invitation_id = rtc_notifications.invitation_id
            AND created_notification.event = 'rtc.invitation.created' AND created_delivery.grant_id = g.id
        ))
        AND NOT EXISTS (
            SELECT 1 FROM rtc_notification_deliveries d
            WHERE d.notification_id = rtc_notifications.id AND d.grant_id = g.id
        )
    )`, now, GrantStatusActive, now).
		Order("CASE WHEN event='rtc.invitation.cancelled' THEN 0 ELSE 1 END, created_at ASC").
		Limit(limit * 4).Find(&notifications).Error; err != nil {
		return err
	}
	for _, notification := range notifications {
		var grants []store.UserPushGrant
		if err := s.db.WithContext(ctx).Where("user_id = ? AND status = ? AND expires_at > ?", notification.UserID, GrantStatusActive, now).Find(&grants).Error; err != nil {
			return err
		}
		for _, grant := range grants {
			quotaFull := false
			err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
				if err := lockRegistrationKey(tx, "rtc-notification-delivery-quota"); err != nil {
					return err
				}
				var count int64
				if err := tx.Model(&store.RTCNotificationDelivery{}).Where("notification_id = ? AND grant_id = ?", notification.ID, grant.ID).Count(&count).Error; err != nil || count > 0 {
					return err
				}
				if notification.Event == "rtc.invitation.cancelled" {
					if err := tx.Model(&store.RTCNotificationDelivery{}).Joins("JOIN rtc_notifications rn ON rn.id = rtc_notification_deliveries.notification_id").Where("rn.invitation_id = ? AND rn.event = ? AND grant_id = ?", notification.InvitationID, "rtc.invitation.created", grant.ID).Count(&count).Error; err != nil {
						return err
					}
					if count == 0 {
						return nil
					}
				}
				if notification.Event == "rtc.invitation.created" && s.rtcMaxDeliveries > 0 {
					if err := tx.Model(&store.RTCNotificationDelivery{}).Where("status IN ? AND notification_id IN (SELECT id FROM rtc_notifications WHERE event = 'rtc.invitation.created')", []string{"queued", "retry", "sending"}).Count(&count).Error; err != nil {
						return err
					}
					if count >= int64(s.rtcMaxDeliveries) {
						quotaFull = true
						return nil
					}
				}
				token, err := randomToken()
				if err != nil {
					return err
				}
				id := uuid.NewString()
				encrypted, err := s.cipher.Encrypt(token, []byte(id))
				if err != nil {
					return err
				}
				job := store.RTCNotificationDelivery{ID: id, NotificationID: notification.ID, GrantID: grant.ID, UserID: grant.UserID, RouteHash: tokenHash(token), RouteCiphertext: encrypted, Status: "queued", NextAttemptAt: now, CreatedAt: now, UpdatedAt: now}
				return tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&job).Error
			})
			if err != nil {
				return err
			}
			if quotaFull {
				return nil
			}
		}
	}
	return nil
}
func (s *Service) rtcEligible(ctx context.Context, n store.RTCNotification, grant store.UserPushGrant) (bool, error) {
	return s.remoteRTCEligible(ctx, n, grant)
}
func (s *Service) dispatchRTC(ctx context.Context, job store.RTCNotificationDelivery) error {
	var n store.RTCNotification
	var grant store.UserPushGrant
	db := s.db.WithContext(ctx)
	if err := db.First(&n, "id = ?", job.NotificationID).Error; err != nil {
		return err
	}
	if err := db.First(&grant, "id = ?", job.GrantID).Error; err != nil {
		return err
	}
	eligible, err := s.rtcEligible(ctx, n, grant)
	if err != nil {
		return s.finishRTC(ctx, job, "retry", "meeting_authority_unavailable", s.now().UTC().Add(time.Second))
	}
	if !eligible {
		return s.finishRTC(ctx, job, "suppressed", "invitation_inactive", time.Time{})
	}
	token, err := s.cipher.Decrypt(job.RouteCiphertext, []byte(job.ID))
	if err != nil {
		return s.finishRTC(ctx, job, "failed", "credential_unavailable", time.Time{})
	}
	sendToken, err := s.cipher.Decrypt(grant.SendTokenCiphertext, []byte(grant.ID))
	if err != nil {
		return s.finishRTC(ctx, job, "failed", "credential_unavailable", time.Time{})
	}
	now := s.now().UTC()
	owned := db.Model(&store.RTCNotificationDelivery{}).
		Where("id = ? AND status = 'sending' AND lock_token = ?", job.ID, job.LockToken).
		Updates(map[string]any{"locked_at": now, "updated_at": now})
	if owned.Error != nil || owned.RowsAffected != 1 {
		return owned.Error
	}
	ttl := int(n.ExpiresAt.Sub(s.now().UTC()).Seconds())
	if ttl < 1 {
		return s.finishRTC(ctx, job, "expired", "ttl_expired", time.Time{})
	}
	digest := s.cipher.BlindIndex("rtc\x00" + n.InvitationID)
	sendCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	// PushKit requires an immediate CallKit report, before the client can
	// resolve the opaque route. Meetings must use ordinary notifications.
	err = s.gateway.Send(sendCtx, grant.GatewayGrantID, sendToken, job.ID, NotificationRequest{
		PreferVoIP: n.IsCall && n.Event == "rtc.invitation.created",
		CallUUID:   n.InvitationID, CallExpiresAt: n.ExpiresAt.UnixMilli(), EventID: n.ID,
		Event: n.Event, RouteToken: token, CollapseKey: hex.EncodeToString(digest[:16]), TTLSeconds: ttl,
	})
	if err == nil {
		return s.finishRTC(ctx, job, "sent", "", time.Time{})
	}
	var gatewayErr *GatewayError
	if errors.As(err, &gatewayErr) && gatewayErr.Kind != GatewayErrorRetry {
		return s.finishRTC(ctx, job, "failed", safeCode(gatewayErr.Code), time.Time{})
	}
	next := s.now().UTC().Add(time.Duration(1<<min(job.Attempts, 3)) * time.Second)
	if !next.Before(n.ExpiresAt) {
		return s.finishRTC(ctx, job, "expired", "ttl_expired", time.Time{})
	}
	return s.finishRTC(ctx, job, "retry", "gateway_unavailable", next)
}
func (s *Service) finishRTC(ctx context.Context, job store.RTCNotificationDelivery, status, code string, next time.Time) error {
	return s.db.WithContext(ctx).Model(&store.RTCNotificationDelivery{}).Where("id = ? AND status = 'sending' AND lock_token = ?", job.ID, job.LockToken).Updates(map[string]any{"status": status, "last_error_code": code, "next_attempt_at": next, "lock_token": "", "locked_at": nil, "updated_at": s.now().UTC()}).Error
}
func (s *Service) resolveRTC(ctx context.Context, user, token string) (Route, error) {
	var job store.RTCNotificationDelivery
	db := s.db.WithContext(ctx)
	if err := db.First(&job, "route_hash = ? AND user_id = ?", tokenHash(token), user).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return Route{}, failure("route_not_found", "来电通知已过期")
		}
		return Route{}, err
	}
	var n store.RTCNotification
	var grant store.UserPushGrant
	if err := db.First(&n, "id = ?", job.NotificationID).Error; err != nil {
		return Route{}, err
	}
	if err := db.First(&grant, "id = ?", job.GrantID).Error; err != nil {
		return Route{}, err
	}
	eligible, err := s.rtcEligible(ctx, n, grant)
	if err != nil {
		return Route{}, err
	}
	if !eligible {
		return Route{}, failure("route_not_found", "来电已结束或已在其他设备接听")
	}
	var invitation store.RTCIntegrationInvitation
	if err := db.First(&invitation, "invitation_id=?", n.InvitationID).Error; err != nil {
		return Route{}, err
	}
	return Route{ConversationID: invitation.ConversationID, RTCSessionID: n.SessionID, RTCInvitationID: n.InvitationID}, nil
}
