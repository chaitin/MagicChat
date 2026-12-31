package gateway

import (
	"github.com/google/uuid"
	"push-gateway/internal/model"
	"push-gateway/internal/provider"
	"strings"
	"testing"
	"time"
)

type recordingAPNs struct{ *recordingProvider }

func (*recordingAPNs) Name() string { return "apns" }

func TestVoIPCredentialAndDeliveryIsolation(t *testing.T) {
	s, db, p, now := newTestService(t)
	if err := db.AutoMigrate(&model.InstallationToken{}); err != nil {
		t.Fatal(err)
	}
	s.providers["apns"] = &recordingAPNs{p}
	install, err := s.RegisterInstallation(t.Context(), RegisterInstallationInput{Provider: "apns", ProviderToken: strings.Repeat("ab", 32), Platform: "ios", Environment: "production"})
	if err != nil {
		t.Fatal(err)
	}
	if err = s.UpdateVoIPToken(t.Context(), install.InstallationID, "wrong", strings.Repeat("cd", 32)); err == nil {
		t.Fatal("unmanaged token mutation accepted")
	}
	if err = s.UpdateVoIPToken(t.Context(), install.InstallationID, install.ManagementToken, strings.Repeat("cd", 32)); err != nil {
		t.Fatal(err)
	}
	grant, err := s.CreateActiveGrant(t.Context(), install.InstallationID, install.ManagementToken)
	if err != nil {
		t.Fatal(err)
	}
	input := NotificationInput{Event: "rtc.invitation.created", PreferVoIP: true, CallUUID: uuid.NewString(), CallExpiresAt: now.Add(25 * time.Second).UnixMilli(), EventID: uuid.NewString(), RouteToken: strings.Repeat("r", 43), CollapseKey: "invitation", IdempotencyKey: "rtc-notification-1", TTLSeconds: 30}
	first, err := s.EnqueueNotification(t.Context(), grant.GrantID, grant.SendToken, testServerKey, input)
	if err != nil {
		t.Fatal(err)
	}
	input.IdempotencyKey = "rtc-notification-duplicate"
	duplicate, err := s.EnqueueNotification(t.Context(), grant.GrantID, grant.SendToken, testServerKey, input)
	if err != nil || !duplicate.Duplicate || duplicate.JobID != first.JobID {
		t.Fatalf("duplicate: %+v %v", duplicate, err)
	}
	if _, err = s.EnqueueNotification(t.Context(), grant.GrantID, grant.SendToken, testServerKey, NotificationInput{Event: EventMessageCreated, RouteToken: "message-route", IdempotencyKey: "message-notification-1"}); err != nil {
		t.Fatal(err)
	}
	if _, err = s.DispatchBatch(t.Context(), 10); err != nil {
		t.Fatal(err)
	}
	if len(p.notifications) != 2 {
		t.Fatalf("notifications=%d", len(p.notifications))
	}
	ring := p.notifications[0]
	if ring.TokenKind != "voip" || ring.Token != strings.Repeat("cd", 32) || ring.CallUUID != input.CallUUID || ring.EventID != input.EventID || ring.ExpiresAt.UnixMilli() != input.CallExpiresAt {
		t.Fatalf("ring=%+v", ring)
	}
	if p.notifications[1].Token != strings.Repeat("ab", 32) || p.notifications[1].TokenKind != "alert" {
		t.Fatalf("alert=%+v", p.notifications[1])
	}
	input.Event = "rtc.invitation.cancelled"
	input.PreferVoIP = true
	input.IdempotencyKey = "cancel-notification-1"
	if _, err = s.EnqueueNotification(t.Context(), grant.GrantID, grant.SendToken, testServerKey, input); err == nil {
		t.Fatal("VoIP cancellation accepted")
	}
	input.PreferVoIP = false
	if _, err = s.EnqueueNotification(t.Context(), grant.GrantID, grant.SendToken, testServerKey, input); err != nil {
		t.Fatal(err)
	}
	if _, err = s.DispatchBatch(t.Context(), 10); err != nil {
		t.Fatal(err)
	}
	if p.notifications[2].TokenKind != "alert" {
		t.Fatal("cancellation used VoIP")
	}
	if err = s.UpdateVoIPToken(t.Context(), install.InstallationID, install.ManagementToken, ""); err != nil {
		t.Fatal(err)
	}
	var stored model.Installation
	if err = db.First(&stored, "id = ?", install.InstallationID).Error; err != nil {
		t.Fatal(err)
	}
	if stored.ProviderToken != strings.Repeat("ab", 32) || stored.Status != model.InstallationStatusActive {
		t.Fatal("VoIP revocation changed alert installation")
	}
}

func TestVoIPInvalidDevicePreservesAlertGrant(t *testing.T) {
	s, db, p, now := newTestService(t)
	if err := db.AutoMigrate(&model.InstallationToken{}); err != nil {
		t.Fatal(err)
	}
	s.providers["apns"] = &recordingAPNs{p}
	install, err := s.RegisterInstallation(t.Context(), RegisterInstallationInput{Provider: "apns", ProviderToken: strings.Repeat("ab", 32), Platform: "ios", Environment: "development"})
	if err != nil {
		t.Fatal(err)
	}
	if err = s.UpdateVoIPToken(t.Context(), install.InstallationID, install.ManagementToken, strings.Repeat("cd", 32)); err != nil {
		t.Fatal(err)
	}
	grant, err := s.CreateActiveGrant(t.Context(), install.InstallationID, install.ManagementToken)
	if err != nil {
		t.Fatal(err)
	}
	p.errors = []error{&provider.SendError{Kind: provider.ErrorInvalidDevice, Code: "unregistered"}}
	_, err = s.EnqueueNotification(t.Context(), grant.GrantID, grant.SendToken, testServerKey, NotificationInput{Event: "rtc.invitation.created", PreferVoIP: true, CallUUID: uuid.NewString(), CallExpiresAt: now.Add(30 * time.Second).UnixMilli(), EventID: uuid.NewString(), RouteToken: strings.Repeat("r", 43), CollapseKey: "call", IdempotencyKey: "rtc-credential-failure"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.DispatchBatch(t.Context(), 10); err != nil {
		t.Fatal(err)
	}
	var count int64
	if err = db.Model(&model.InstallationToken{}).Count(&count).Error; err != nil || count != 0 {
		t.Fatalf("remaining VoIP tokens: %d %v", count, err)
	}
	if _, err = s.EnqueueNotification(t.Context(), grant.GrantID, grant.SendToken, testServerKey, NotificationInput{Event: EventMessageCreated, RouteToken: "alert-route", IdempotencyKey: "alert-after-voip-failure"}); err != nil {
		t.Fatal(err)
	}
	if _, err = s.DispatchBatch(t.Context(), 10); err != nil {
		t.Fatal(err)
	}
	if len(p.notifications) != 2 || p.notifications[1].Token != strings.Repeat("ab", 32) {
		t.Fatal("alert grant no longer usable")
	}
}
