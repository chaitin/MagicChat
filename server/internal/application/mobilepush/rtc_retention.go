package mobilepush

import (
	"app/internal/store"
	"context"

	"gorm.io/gorm"
)

// Notification retention belongs to this host. Expired routes and terminal
// delivery history need no access to meeting/media state owned by another service.
func (s *Service) cleanupRTCNotifications(ctx context.Context, limit int) error {
	cutoff := s.now().UTC().Add(-terminalRetention)
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		deliveries := tx.Model(&store.RTCNotificationDelivery{}).Select("id").
			Where("status IN ? AND updated_at<? AND notification_id IN (SELECT id FROM rtc_notifications WHERE expires_at<?)", []string{"sent", "failed", "expired", "suppressed"}, cutoff, cutoff).Limit(limit)
		if err := tx.Where("id IN (?)", deliveries).Delete(&store.RTCNotificationDelivery{}).Error; err != nil {
			return err
		}
		notifications := tx.Model(&store.RTCNotification{}).Select("id").Where("expires_at<? AND NOT EXISTS(SELECT 1 FROM rtc_notification_deliveries d WHERE d.notification_id=rtc_notifications.id)", cutoff).Limit(limit)
		return tx.Where("id IN (?)", notifications).Delete(&store.RTCNotification{}).Error
	})
}
