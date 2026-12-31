package mobilepush

import (
	"app/internal/store"
	"errors"
	"testing"

	"gorm.io/gorm"
)

func TestPushUsesDeliveredEligibilityWithoutChatOrMeetingQueries(t *testing.T) {
	s, n, g := rtcPushFixture(t)
	// No chat relation reads or remote authority are required to deliver.
	s.db.Callback().Query().Before("gorm:query").Register("test:no-relations", func(tx *gorm.DB) {
		if tx.Statement.Table == "conversations" || tx.Statement.Table == "conversation_members" {
			tx.AddError(errors.New("unexpected relation query"))
		}
	})
	if _, err := s.DispatchRTCBatch(t.Context(), 10); err != nil {
		t.Fatal(err)
	}
	if len(g.calls) != 1 {
		t.Fatalf("deliveries=%d", len(g.calls))
	}
	updatePushMirror(t, s, n, map[string]any{"status": "cancelled"})
	if _, err := s.ResolveRoute(t.Context(), n.UserID, g.calls[0].Notification.RouteToken); ErrorCodeOf(err) != "route_not_found" {
		t.Fatal("cancelled route accepted", err)
	}
}
func TestPushStorageOutageRetriesWithinOriginalDeadline(t *testing.T) {
	s, n, g := rtcPushFixture(t)
	s.db.Callback().Query().Before("gorm:query").Register("test:eligibility-outage", func(tx *gorm.DB) {
		if tx.Statement.Table == "rtc_integration_invitations" {
			tx.AddError(errors.New("temporary database outage"))
		}
	})
	if _, err := s.DispatchRTCBatch(t.Context(), 10); err != nil {
		t.Fatal(err)
	}
	var job store.RTCNotificationDelivery
	if err := s.db.First(&job, "notification_id=?", n.ID).Error; err != nil {
		t.Fatal(err)
	}
	if job.Status != "retry" || len(g.calls) != 0 {
		t.Fatalf("outage disposition: %+v", job)
	}
}
