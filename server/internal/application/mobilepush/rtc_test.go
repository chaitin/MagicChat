package mobilepush

import (
	"app/internal/store"
	"context"
	"encoding/json"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
)

func rtcPushFixture(t *testing.T) (*Service, store.RTCNotification, *fakeGateway) {
	t.Helper()
	s, db, gateway, _ := newPushTestService(t)
	s.rtcEnabled = true
	s.now = time.Now
	if dsn := os.Getenv("POSTGRES_TEST_DSN"); dsn != "" {
		base, err := store.OpenPostgres(dsn)
		if err != nil {
			t.Fatal(err)
		}
		schema := "rtc_push_" + strings.ReplaceAll(uuid.NewString(), "-", "")
		if err = base.Exec("CREATE SCHEMA " + schema).Error; err != nil {
			t.Fatal(err)
		}
		u, err := url.Parse(dsn)
		if err != nil {
			t.Fatal(err)
		}
		q := u.Query()
		q.Set("search_path", schema)
		u.RawQuery = q.Encode()
		db, err = store.OpenPostgres(u.String())
		if err != nil {
			t.Fatal(err)
		}
		if err = store.RunGooseMigrations(db, "postgres", "../../../migrations"); err != nil {
			t.Fatal(err)
		}
		s.db = db
		s.routes.db = db
		s.grants.db = db
		t.Cleanup(func() {
			sql, _ := db.DB()
			sql.Close()
			_ = base.Exec("DROP SCHEMA " + schema + " CASCADE").Error
			sql, _ = base.DB()
			sql.Close()
		})
	}

	if db.Dialector.Name() != "postgres" {
		if err := db.AutoMigrate(&store.RTCIntegrationTarget{}, &store.RTCIntegrationInvitation{}, &store.UserBlock{}, &store.UserFriendship{}, &store.RTCNotification{}, &store.RTCNotificationDelivery{}); err != nil {
			t.Fatal(err)
		}
	}
	a := insertPushUser(t, db, "rtc-alice@test")
	b := insertPushUser(t, db, "rtc-bob@test")
	c := insertPushConversation(t, db, a, b, time.Now().UTC())
	_, err := registerPushTestGrant(t, s, db, RegisterGrantCommand{UserID: b.ID, InstallationID: uuid.NewString(), GatewayGrantID: uuid.NewString(), SendToken: "rtc-send-token-abcdefghijklmnopqrstuvwxyz", Platform: "ios", ExpiresAt: time.Now().Add(time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	sessionID, invitationID := uuid.NewString(), uuid.NewString()
	expiry := time.Now().UTC().Add(30 * time.Second)
	mirror := store.RTCIntegrationInvitation{Deliverable: true, DeliveryVersion: 1, ConversationID: c.ID, InvitationID: invitationID, IntegrationID: "meet", SessionID: sessionID, UserID: b.ID, InviterID: a.ID, CallUUID: invitationID, Status: "pending", Version: 2, ExpiresAt: expiry}
	if err := db.Create(&mirror).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&store.RTCIntegrationTarget{IntegrationID: "meet", SessionID: sessionID, ConversationID: c.ID, InviterID: a.ID, TargetType: "user", TargetID: b.ID}).Error; err != nil {
		t.Fatal(err)
	}
	n := store.RTCNotification{ID: uuid.NewString(), SessionID: sessionID, InvitationID: invitationID, UserID: b.ID, Event: "rtc.invitation.created", IsCall: true, CreatedAt: time.Now().UTC(), ExpiresAt: expiry}
	if err := db.Create(&n).Error; err != nil {
		t.Fatal(err)
	}

	return s, n, gateway
}
func TestRTCNotificationDispatchImmediateAndIdempotent(t *testing.T) {
	s, n, g := rtcPushFixture(t)
	for i := 0; i < 2; i++ {
		if _, err := s.DispatchRTCBatch(t.Context(), 10); err != nil {
			t.Fatal(err)
		}
	}
	if len(g.calls) != 1 {
		t.Fatalf("deliveries=%d", len(g.calls))
	}
	notification := g.calls[0].Notification
	if !notification.PreferVoIP || notification.CallUUID != n.InvitationID || notification.EventID != n.ID || notification.CallExpiresAt != n.ExpiresAt.UnixMilli() || notification.Event != "rtc.invitation.created" || notification.TTLSeconds > 30 || notification.TTLSeconds < 1 {
		t.Fatal(notification)
	}
	route, err := s.ResolveRoute(t.Context(), n.UserID, notification.RouteToken)
	if err != nil {
		t.Fatal(err)
	}
	if route.RTCSessionID != n.SessionID || route.RTCInvitationID != n.InvitationID || route.MessageID != "" {
		t.Fatal(route)
	}
	if _, err = s.ResolveRoute(t.Context(), uuid.NewString(), notification.RouteToken); ErrorCodeOf(err) != "route_not_found" {
		t.Fatal("cross-account route authorized", err)
	}
}

func TestSharedMeetingPushResolvesTheSelectedUsersOwnConversation(t *testing.T) {
	s, n, gateway := rtcPushFixture(t)
	if err := s.db.Model(&n).Update("is_call", false).Error; err != nil {
		t.Fatal(err)
	}
	authority := pushMirror(t, s, n)
	conversationID := authority.ConversationID
	if _, err := s.DispatchRTCBatch(t.Context(), 10); err != nil {
		t.Fatal(err)
	}
	if len(gateway.calls) != 1 {
		t.Fatalf("deliveries=%d", len(gateway.calls))
	}
	if gateway.calls[0].Notification.PreferVoIP {
		t.Fatal("meeting invitation must use an ordinary notification")
	}
	route, err := s.ResolveRoute(t.Context(), n.UserID, gateway.calls[0].Notification.RouteToken)
	if err != nil {
		t.Fatal(err)
	}
	if route.ConversationID != conversationID || route.RTCSessionID != n.SessionID {
		t.Fatalf("route=%+v", route)
	}
	if err = s.db.Model(&store.ConversationMember{}).Where("conversation_id=? AND member_id=?", conversationID, n.UserID).Update("left_at", time.Now()).Error; err != nil {
		t.Fatal(err)
	}
	updatePushMirror(t, s, n, map[string]any{"status": "cancelled"})
	if _, err = s.ResolveRoute(t.Context(), n.UserID, gateway.calls[0].Notification.RouteToken); ErrorCodeOf(err) != "route_not_found" {
		t.Fatalf("removed member route error=%v", err)
	}
}

func TestRTCNotificationDeliveryQuotaAcrossReplicasAndCancellation(t *testing.T) {
	s, n, gateway := rtcPushFixture(t)
	if s.db.Dialector.Name() != "postgres" {
		// SQLite cannot upgrade concurrent readers into writers; production
		// uses the shared PostgreSQL advisory lock tested by this same scenario.
		db, err := s.db.DB()
		if err != nil {
			t.Fatal(err)
		}
		db.SetMaxOpenConns(1)
	}
	s.rtcMaxDeliveries = 1
	_, err := registerPushTestGrant(t, s, s.db, RegisterGrantCommand{UserID: n.UserID, InstallationID: uuid.NewString(), GatewayGrantID: uuid.NewString(), SendToken: "rtc-additional-send-token-abcdefghijklmnopqrstuvwxyz", Platform: "ios", ExpiresAt: time.Now().Add(time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	peer := *s
	var wg sync.WaitGroup
	failures := make(chan error, 2)
	for _, service := range []*Service{s, &peer} {
		wg.Add(1)
		go func(service *Service) { defer wg.Done(); failures <- service.expandRTCNotifications(t.Context(), 10) }(service)
	}
	wg.Wait()
	close(failures)
	for err := range failures {
		if err != nil {
			t.Fatal(err)
		}
	}
	var jobs []store.RTCNotificationDelivery
	if err = s.db.Find(&jobs).Error; err != nil {
		t.Fatal(err)
	}
	if len(jobs) != 1 {
		t.Fatalf("last delivery slot allocated %d times", len(jobs))
	}
	// Existing jobs keep their identity; once one finishes, the next authorized
	// device can consume the slot, without dropping the durable business event.
	if err = s.db.Model(&jobs[0]).Update("status", "sent").Error; err != nil {
		t.Fatal(err)
	}
	if err = s.expandRTCNotifications(t.Context(), 10); err != nil {
		t.Fatal(err)
	}
	var queued int64
	if err = s.db.Model(&store.RTCNotificationDelivery{}).Where("status = 'queued'").Count(&queued).Error; err != nil {
		t.Fatal(err)
	}
	if queued != 1 {
		t.Fatal("slot was not reused")
	}
	cancel := store.RTCNotification{ID: uuid.NewString(), SessionID: n.SessionID, InvitationID: n.InvitationID, UserID: n.UserID, Event: "rtc.invitation.cancelled", CreatedAt: time.Now().UTC(), ExpiresAt: time.Now().UTC().Add(30 * time.Second)}
	if err = s.db.Create(&cancel).Error; err != nil {
		t.Fatal(err)
	}
	if err = s.expandRTCNotifications(t.Context(), 10); err != nil {
		t.Fatal(err)
	}
	var cancellations int64
	if err = s.db.Model(&store.RTCNotificationDelivery{}).Where("notification_id = ?", cancel.ID).Count(&cancellations).Error; err != nil {
		t.Fatal(err)
	}
	if cancellations != 2 {
		t.Fatal("full incoming queue blocked cancellation")
	}
	if err = s.db.Model(&store.RTCIntegrationInvitation{}).Where("invitation_id = ?", n.InvitationID).Update("status", "cancelled").Error; err != nil {
		t.Fatal(err)
	}
	if _, err = s.DispatchRTCBatch(t.Context(), 1); err != nil {
		t.Fatal(err)
	}
	if len(gateway.calls) != 1 || gateway.calls[0].Notification.Event != "rtc.invitation.cancelled" {
		t.Fatal("queued incoming calls delayed cancellation")
	}
}
func TestRTCQueuedInvitationSuppressedAfterAccept(t *testing.T) {
	s, n, g := rtcPushFixture(t)
	if err := s.expandRTCNotifications(t.Context(), 10); err != nil {
		t.Fatal(err)
	}
	if err := s.db.Model(&store.RTCIntegrationInvitation{}).Where("invitation_id = ?", n.InvitationID).Update("status", "accepted").Error; err != nil {
		t.Fatal(err)
	}
	cancel := n
	cancel.ID = uuid.NewString()
	cancel.Event = "rtc.invitation.cancelled"
	if err := s.db.Create(&cancel).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := s.DispatchRTCBatch(t.Context(), 10); err != nil {
		t.Fatal(err)
	}
	if len(g.calls) != 1 || g.calls[0].Notification.Event != "rtc.invitation.cancelled" || g.calls[0].Notification.PreferVoIP {
		t.Fatal(g.calls)
	}
	var job store.RTCNotificationDelivery
	if err := s.db.First(&job, "notification_id = ?", n.ID).Error; err != nil {
		t.Fatal(err)
	}
	if job.Status != "suppressed" {
		t.Fatal(job)
	}
}
func TestRTCQueuedInvitationRechecksRecipientOccupancy(t *testing.T) {
	for _, state := range []string{"reserved", "active", "quarantined"} {
		for _, sameSession := range []bool{false, true} {
			name := state + "/other-session"
			if sameSession {
				name = state + "/same-session"
			}
			t.Run(name, func(t *testing.T) {
				s, n, gateway := rtcPushFixture(t)
				if err := s.expandRTCNotifications(t.Context(), 10); err != nil {
					t.Fatal(err)
				}
				// Occupancy belongs to the meeting authority, not local tables.
				updatePushMirror(t, s, n, map[string]any{"deliverable": sameSession})
				if _, err := s.DispatchRTCBatch(t.Context(), 10); err != nil {
					t.Fatal(err)
				}
				var job store.RTCNotificationDelivery
				if err := s.db.First(&job, "notification_id = ?", n.ID).Error; err != nil {
					t.Fatal(err)
				}
				if sameSession {
					if len(gateway.calls) != 1 || job.Status != "sent" {
						t.Fatalf("same call's reservation prevented incoming delivery: calls=%d status=%s", len(gateway.calls), job.Status)
					}
				} else if len(gateway.calls) != 0 || job.Status != "suppressed" {
					t.Fatalf("occupied recipient rang: calls=%d status=%s", len(gateway.calls), job.Status)
				}
				callsBeforeCancel := len(gateway.calls)
				if err := s.db.Model(&store.RTCIntegrationInvitation{}).Where("invitation_id = ?", n.InvitationID).Update("status", "cancelled").Error; err != nil {
					t.Fatal(err)
				}
				n.ID = uuid.NewString()
				n.Event = "rtc.invitation.cancelled"
				if err := s.db.Create(&n).Error; err != nil {
					t.Fatal(err)
				}
				if _, err := s.DispatchRTCBatch(t.Context(), 10); err != nil {
					t.Fatal(err)
				}
				if len(gateway.calls) != callsBeforeCancel+1 || gateway.calls[callsBeforeCancel].Notification.Event != "rtc.invitation.cancelled" {
					t.Fatal("occupancy blocked cancellation", gateway.calls)
				}
			})
		}
	}
}

func TestRTCDNDAndRevokedMembershipBlockLateNotification(t *testing.T) {
	for _, kind := range []string{"dnd", "removed", "expired"} {
		t.Run(kind, func(t *testing.T) {
			s, n, g := rtcPushFixture(t)
			if err := s.expandRTCNotifications(t.Context(), 10); err != nil {
				t.Fatal(err)
			}
			conversationID := pushMirror(t, s, n).ConversationID
			if kind == "dnd" {
				updatePushMirror(t, s, n, map[string]any{"deliverable": false})
			}
			if kind == "removed" {
				if err := s.db.Model(&store.ConversationMember{}).Where("conversation_id = ? AND member_id = ?", conversationID, n.UserID).Update("left_at", time.Now()).Error; err != nil {
					t.Fatal(err)
				}
			}
			if kind == "removed" {
				updatePushMirror(t, s, n, map[string]any{"status": "cancelled"})
			}
			if kind == "expired" {
				if err := s.db.Model(&store.RTCNotification{}).Where("id = ?", n.ID).Update("expires_at", time.Now().Add(-time.Second)).Error; err != nil {
					t.Fatal(err)
				}
			}
			if _, err := s.DispatchRTCBatch(t.Context(), 10); err != nil {
				t.Fatal(err)
			}
			if len(g.calls) != 0 {
				t.Fatal("stale invite rang")
			}
		})
	}
}
func TestRTCCardRecordsSkipOrdinaryPush(t *testing.T) {
	s, db, _, now := newPushTestService(t)
	a := insertPushUser(t, db, "record-a@test")
	b := insertPushUser(t, db, "record-b@test")
	c := insertPushConversation(t, db, a, b, now)
	sessionID := uuid.NewString()
	body, _ := json.Marshal(map[string]any{"type": "card", "title": "语音通话", "description": "通话已结束", "url": "/meetings/" + sessionID, "rtc": map[string]any{"session_id": sessionID, "purpose": "session_ended", "version": 2, "kind": "call", "media_mode": "audio"}})
	if err := s.db.Create(&store.Message{ID: uuid.NewString(), ConversationID: c.ID, Seq: 1, SenderType: "system", Body: body, CreatedAt: now, UpdatedAt: now}).Error; err != nil {
		t.Fatal(err)
	}
	var count int64
	if err := db.Model(&store.MobilePushEvent{}).Count(&count).Error; err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatal("RTC history triggered ordinary alert")
	}
}

func TestRTCDevicePreferenceRecheckedBeforeSendAndCancellationStillDelivered(t *testing.T) {
	for _, legacy := range []bool{false, true} {
		t.Run(map[bool]string{false: "mapped-device", true: "legacy-installation"}[legacy], func(t *testing.T) {
			s, n, gateway := rtcPushFixture(t)
			var original store.UserPushGrant
			if err := s.db.First(&original, "user_id = ?", n.UserID).Error; err != nil {
				t.Fatal(err)
			}
			deviceID := original.InstallationID
			if !legacy {
				deviceID = uuid.NewString()
				if err := s.db.Model(&original).Update("rtc_device_id", deviceID).Error; err != nil {
					t.Fatal(err)
				}
			}
			_, err := registerPushTestGrant(t, s, s.db, RegisterGrantCommand{UserID: n.UserID, InstallationID: uuid.NewString(), RTCDeviceID: uuid.NewString(), GatewayGrantID: uuid.NewString(), SendToken: "other-device-token-abcdefghijklmnopqrstuvwxyz", Platform: "ios", ExpiresAt: time.Now().Add(time.Hour)})
			if err != nil {
				t.Fatal(err)
			}
			// Queue while enabled, then change the preference before the worker sends.
			if err = s.expandRTCNotifications(t.Context(), 10); err != nil {
				t.Fatal(err)
			}
			disabled, _ := json.Marshal([]string{deviceID})
			updatePushMirror(t, s, n, map[string]any{"disabled_devices": disabled})
			if _, err = s.DispatchRTCBatch(t.Context(), 10); err != nil {
				t.Fatal(err)
			}
			if len(gateway.calls) != 1 || gateway.calls[0].GrantID == original.GatewayGrantID {
				t.Fatal("disabled device rang or enabled device was suppressed", gateway.calls)
			}
			var job store.RTCNotificationDelivery
			if err = s.db.First(&job, "notification_id = ? AND grant_id = ?", n.ID, original.ID).Error; err != nil || job.Status != "suppressed" {
				t.Fatal("queued delivery did not recheck device preference", job, err)
			}
			if err = s.db.Model(&store.RTCIntegrationInvitation{}).Where("invitation_id = ?", n.InvitationID).Update("status", "cancelled").Error; err != nil {
				t.Fatal(err)
			}
			cancel := n
			cancel.ID = uuid.NewString()
			cancel.Event = "rtc.invitation.cancelled"
			if err = s.db.Create(&cancel).Error; err != nil {
				t.Fatal(err)
			}
			if _, err = s.DispatchRTCBatch(t.Context(), 10); err != nil {
				t.Fatal(err)
			}
			if len(gateway.calls) != 3 {
				t.Fatal("device setting prevented cancellation", gateway.calls)
			}
			for _, call := range gateway.calls[1:] {
				if call.Notification.Event != "rtc.invitation.cancelled" || call.Notification.PreferVoIP {
					t.Fatal("cancellation used incoming/VoIP channel", call)
				}
			}
		})
	}
}

func TestRTCGrantRegistrationPersistsAndValidatesStableDeviceMapping(t *testing.T) {
	s, n, _ := rtcPushFixture(t)
	var stored store.UserPushGrant
	if err := s.db.First(&stored, "user_id = ?", n.UserID).Error; err != nil {
		t.Fatal(err)
	}
	cmd := RegisterGrantCommand{UserID: n.UserID, InstallationID: stored.InstallationID, SessionID: stored.SessionID, GatewayGrantID: stored.GatewayGrantID, RTCDeviceID: uuid.NewString(), SendToken: "replacement-send-token-abcdefghijklmnopqrstuvwxyz", Platform: "ios", ExpiresAt: time.Now().Add(time.Hour)}
	if _, err := s.RegisterGrant(t.Context(), cmd); err != nil {
		t.Fatal(err)
	}
	var mapped store.UserPushGrant
	if err := s.db.First(&mapped, "id = ?", stored.ID).Error; err != nil || mapped.RTCDeviceID != cmd.RTCDeviceID {
		t.Fatal("mapping not persisted", mapped, err)
	}
	originalID := cmd.RTCDeviceID
	cmd.RTCDeviceID = ""
	if _, err := s.RegisterGrant(t.Context(), cmd); err != nil {
		t.Fatal(err)
	}
	if err := s.db.First(&mapped, "id = ?", stored.ID).Error; err != nil || mapped.RTCDeviceID != originalID {
		t.Fatal("older registration erased mapping", mapped, err)
	}
	cmd.RTCDeviceID = "invalid/device"
	if _, err := s.RegisterGrant(t.Context(), cmd); failureCode(err) != "invalid_request" {
		t.Fatal("invalid mapping accepted", err)
	}
}

type rtcGatewayFunc func(context.Context, string, string, string, NotificationRequest) error

func (f rtcGatewayFunc) Send(ctx context.Context, grant, token, key string, n NotificationRequest) error {
	return f(ctx, grant, token, key, n)
}

func TestRTCBatchRenewsEachOwnedLeaseBeforeSending(t *testing.T) {
	s, n, _ := rtcPushFixture(t)
	now := time.Now().UTC()
	s.now = func() time.Time { return now }
	for i := 0; i < 2; i++ {
		_, err := registerPushTestGrant(t, s, s.db, RegisterGrantCommand{UserID: n.UserID, InstallationID: uuid.NewString(), GatewayGrantID: uuid.NewString(), SendToken: "additional-send-token-abcdefghijklmnopqrstuvwxyz", Platform: "ios", ExpiresAt: now.Add(time.Hour)})
		if err != nil {
			t.Fatal(err)
		}
	}
	calls := 0
	s.gateway = rtcGatewayFunc(func(_ context.Context, _, _, key string, _ NotificationRequest) error {
		var job store.RTCNotificationDelivery
		if err := s.db.First(&job, "id = ?", key).Error; err != nil {
			t.Fatal(err)
		}
		if job.LockedAt == nil || !job.LockedAt.Equal(now) {
			t.Fatalf("lease not renewed: %+v", job)
		}
		calls++
		now = now.Add(2600 * time.Millisecond)
		return nil
	})
	if _, err := s.DispatchRTCBatch(t.Context(), 10); err != nil {
		t.Fatal(err)
	}
	var sent int64
	if err := s.db.Model(&store.RTCNotificationDelivery{}).Where("status = 'sent'").Count(&sent).Error; err != nil {
		t.Fatal(err)
	}
	if calls != 3 || sent != 3 {
		t.Fatalf("calls=%d sent=%d", calls, sent)
	}
}

func TestRTCDoesNotSendAfterLeaseOwnershipChanges(t *testing.T) {
	s, _, g := rtcPushFixture(t)
	if err := s.expandRTCNotifications(t.Context(), 10); err != nil {
		t.Fatal(err)
	}
	var job store.RTCNotificationDelivery
	if err := s.db.First(&job).Error; err != nil {
		t.Fatal(err)
	}
	job.Status, job.LockToken = "sending", "previous-owner"
	if err := s.db.Model(&store.RTCNotificationDelivery{}).Where("id = ?", job.ID).Updates(map[string]any{"status": "sending", "lock_token": "new-owner", "locked_at": time.Now()}).Error; err != nil {
		t.Fatal(err)
	}
	if err := s.dispatchRTC(t.Context(), job); err != nil {
		t.Fatal(err)
	}
	if len(g.calls) != 0 {
		t.Fatal("stale worker sent notification")
	}
}

func TestRTCWorkerDeliversWhileChatGatewayIsBlocked(t *testing.T) {
	s, n, _ := rtcPushFixture(t)
	sqlDB, _ := s.db.DB()
	sqlDB.SetMaxOpenConns(1)
	authority := pushMirror(t, s, n)
	if err := s.db.Delete(&n).Error; err != nil {
		t.Fatal(err)
	}
	if err := enqueueTestMessage(s, MessageDelivery{UserID: n.UserID, ConversationID: authority.ConversationID, MessageID: uuid.NewString(), SenderType: store.MessageSenderTypeUser, SenderID: authority.InviterID}); err != nil {
		t.Fatal(err)
	}
	chatStarted, rtcSent := make(chan struct{}), make(chan struct{})
	s.gateway = rtcGatewayFunc(func(ctx context.Context, _, _, _ string, req NotificationRequest) error {
		if req.Event == "rtc.invitation.created" {
			close(rtcSent)
			return nil
		}
		close(chatStarted)
		<-ctx.Done()
		return ctx.Err()
	})
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() { defer close(done); s.RunWorker(ctx) }()
	defer func() {
		cancel()
		select {
		case <-done:
		case <-time.After(3 * time.Second):
			t.Error("worker did not stop")
		}
	}()
	select {
	case <-chatStarted:
	case <-time.After(3 * time.Second):
		t.Fatal("chat send did not start")
	}
	if err := s.db.Create(&n).Error; err != nil {
		t.Fatal(err)
	}
	select {
	case <-rtcSent:
	case <-time.After(3 * time.Second):
		t.Fatal("RTC blocked by chat delivery")
	}
}

func TestUndeliverableCancellationsDoNotStarveNewInvitations(t *testing.T) {
	s, n, _ := rtcPushFixture(t)
	var grant store.UserPushGrant
	if err := s.db.First(&grant, "user_id = ?", n.UserID).Error; err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 4; i++ {
		invitationID := uuid.NewString()
		var original store.RTCIntegrationInvitation
		if err := s.db.First(&original, "invitation_id = ?", n.InvitationID).Error; err != nil {
			t.Fatal(err)
		}
		original.InvitationID, original.Status = invitationID, "cancelled"
		if err := s.db.Create(&original).Error; err != nil {
			t.Fatal(err)
		}
		created := n
		created.ID, created.InvitationID = uuid.NewString(), invitationID
		created.ExpiresAt = time.Now().UTC().Add(-time.Second)
		if err := s.db.Create(&created).Error; err != nil {
			t.Fatal(err)
		}
		oldDelivery := store.RTCNotificationDelivery{ID: uuid.NewString(), NotificationID: created.ID, GrantID: grant.ID, UserID: n.UserID, RouteHash: []byte(uuid.NewString()), Status: "sent", CreatedAt: time.Now(), UpdatedAt: time.Now(), NextAttemptAt: time.Now()}
		if err := s.db.Create(&oldDelivery).Error; err != nil {
			t.Fatal(err)
		}
		cancellation := n
		cancellation.ID, cancellation.InvitationID, cancellation.Event = uuid.NewString(), invitationID, "rtc.invitation.cancelled"
		if err := s.db.Create(&cancellation).Error; err != nil {
			t.Fatal(err)
		}
		cancelledDelivery := oldDelivery
		cancelledDelivery.ID, cancelledDelivery.NotificationID, cancelledDelivery.RouteHash = uuid.NewString(), cancellation.ID, []byte(uuid.NewString())
		if err := s.db.Create(&cancelledDelivery).Error; err != nil {
			t.Fatal(err)
		}
	}
	// The new installation did not receive any of the earlier invitations.
	_, err := registerPushTestGrant(t, s, s.db, RegisterGrantCommand{UserID: n.UserID, InstallationID: uuid.NewString(), GatewayGrantID: uuid.NewString(), SendToken: "new-installation-send-token-abcdefghijklmnopqrstuvwxyz", Platform: "ios", ExpiresAt: time.Now().Add(time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	for pass := 0; pass < 3; pass++ {
		if err := s.expandRTCNotifications(t.Context(), 1); err != nil {
			t.Fatal(err)
		}
		var count int64
		if err := s.db.Model(&store.RTCNotificationDelivery{}).Where("notification_id = ?", n.ID).Count(&count).Error; err != nil {
			t.Fatal(err)
		}
		if count != 2 {
			t.Fatalf("pass %d: new invitation reached %d grants, want 2", pass, count)
		}
	}
	var cancellations int64
	if err := s.db.Model(&store.RTCNotificationDelivery{}).Where("notification_id IN (SELECT id FROM rtc_notifications WHERE event = 'rtc.invitation.cancelled')").Count(&cancellations).Error; err != nil {
		t.Fatal(err)
	}
	if cancellations != 4 {
		t.Fatalf("unexpected cancellation deliveries: %d", cancellations)
	}
}

func pushMirror(t *testing.T, s *Service, n store.RTCNotification) store.RTCIntegrationInvitation {
	t.Helper()
	var row store.RTCIntegrationInvitation
	if err := s.db.First(&row, "invitation_id=?", n.InvitationID).Error; err != nil {
		t.Fatal(err)
	}
	return row
}
func updatePushMirror(t *testing.T, s *Service, n store.RTCNotification, updates map[string]any) {
	t.Helper()
	if err := s.db.Model(&store.RTCIntegrationInvitation{}).Where("invitation_id=?", n.InvitationID).Updates(updates).Error; err != nil {
		t.Fatal(err)
	}
}
