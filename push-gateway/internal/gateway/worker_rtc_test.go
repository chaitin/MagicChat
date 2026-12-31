package gateway

import (
	"context"
	"strings"
	"testing"
	"time"

	"push-gateway/internal/provider"

	"github.com/google/uuid"
)

type blockingChatProvider struct {
	*recordingProvider
	chatStarted chan struct{}
	rtcSent     chan struct{}
}

func (p *blockingChatProvider) Send(ctx context.Context, n provider.Notification) (provider.Receipt, error) {
	if n.Event == "rtc.invitation.created" {
		close(p.rtcSent)
		return provider.Receipt{MessageID: "rtc"}, nil
	}
	close(p.chatStarted)
	<-ctx.Done()
	return provider.Receipt{}, ctx.Err()
}
func TestRTCWorkerDeliversWhileChatProviderIsBlocked(t *testing.T) {
	s, db, p, now := newTestService(t)
	sqlDB, _ := db.DB()
	sqlDB.SetMaxOpenConns(1)
	blocked := &blockingChatProvider{recordingProvider: p, chatStarted: make(chan struct{}), rtcSent: make(chan struct{})}
	s.providers["fake"] = blocked
	install, err := s.RegisterInstallation(t.Context(), RegisterInstallationInput{Provider: "fake", ProviderToken: "blocked-chat-device", Platform: "android"})
	if err != nil {
		t.Fatal(err)
	}
	grant, err := s.CreateActiveGrant(t.Context(), install.InstallationID, install.ManagementToken)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.EnqueueNotification(t.Context(), grant.GrantID, grant.SendToken, testServerKey, NotificationInput{Event: EventMessageCreated, RouteToken: "chat-route", IdempotencyKey: "blocked-chat"}); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() { defer close(done); s.RunWorker(ctx, WorkerOptions{PollInterval: 10 * time.Millisecond}) }()
	defer func() {
		cancel()
		select {
		case <-done:
		case <-time.After(3 * time.Second):
			t.Error("worker did not stop")
		}
	}()
	select {
	case <-blocked.chatStarted:
	case <-time.After(3 * time.Second):
		t.Fatal("chat send did not start")
	}
	_, err = s.EnqueueNotification(t.Context(), grant.GrantID, grant.SendToken, testServerKey, NotificationInput{Event: "rtc.invitation.created", CallUUID: uuid.NewString(), CallExpiresAt: now.Add(30 * time.Second).UnixMilli(), EventID: uuid.NewString(), RouteToken: strings.Repeat("r", 43), CollapseKey: "incoming", IdempotencyKey: "incoming-call", TTLSeconds: 30})
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-blocked.rtcSent:
	case <-time.After(3 * time.Second):
		t.Fatal("RTC blocked by chat provider")
	}
}
