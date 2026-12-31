package jpush

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"push-gateway/internal/provider"
)

func TestRTCInvitationAndCancelHTTPPayload(t *testing.T) {
	for _, event := range []string{"rtc.invitation.created", "rtc.invitation.cancelled"} {
		t.Run(event, func(t *testing.T) {
			now := time.Now()
			var payload pushRequest
			s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
					t.Error(err)
				}
				_, _ = w.Write([]byte(`{"msg_id":"rtc-receipt"}`))
			}))
			defer s.Close()
			p, err := New(Config{AppKey: "test-app", MasterSecret: "test-secret", Endpoint: s.URL, Now: func() time.Time { return now }})
			if err != nil {
				t.Fatal(err)
			}
			n := provider.Notification{Token: "registration-id-123456", Platform: "android", Environment: "production", Event: event, GrantID: "grant", RouteToken: strings.Repeat("r", 43), CallUUID: "4f8f9f84-1302-4c40-af80-5d37bb7f3f6c", CallExpiresAt: now.Add(20 * time.Second).UnixMilli(), EventID: "rtc-event", ExpiresAt: now.Add(20 * time.Second), CollapseKey: "invitation", RequestIdentifier: "rtc-cid"}
			receipt, err := p.Send(t.Context(), n)
			if err != nil || receipt.MessageID != "rtc-receipt" {
				t.Fatalf("receipt=%v err=%v", receipt, err)
			}
			x := payload.Notification.Android.Extras
			if x["event"] != event || x["call_uuid"] != n.CallUUID || x["event_id"] != n.EventID || x["grant_id"] != n.GrantID || x["route_token"] != n.RouteToken {
				t.Fatal("RTC routing metadata was lost")
			}
			if payload.Options.TimeToLive != 20 || payload.CID != "rtc-cid" {
				t.Fatal("RTC delivery deadline or retry identity changed")
			}
			for _, key := range []string{"token", "livekit_token", "livekit_url", "rtc_session_id"} {
				if _, ok := x[key]; ok {
					t.Errorf("unexpected media field %s", key)
				}
			}
		})
	}
}
