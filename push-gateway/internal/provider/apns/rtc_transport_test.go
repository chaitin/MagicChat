package apns

import (
	"crypto/ecdsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"push-gateway/internal/provider"
)

func TestRTCVoIPOverTLSHTTP2(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
		reason string
		kind   provider.ErrorKind
	}{
		{"accepted", 200, "", ""},
		{"unregistered", 410, "Unregistered", provider.ErrorInvalidDevice},
		{"throttled", 429, "TooManyRequests", provider.ErrorTransient},
		{"unavailable", 503, "ServiceUnavailable", provider.ErrorTransient},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var p *Provider
			requests := 0
			s := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests++
				if r.ProtoMajor != 2 || r.TLS == nil || r.Method != http.MethodPost {
					t.Errorf("expected TLS HTTP/2 POST, got %s %s", r.Method, r.Proto)
				}
				if r.Header.Get("apns-topic") != "cloud.baizhi.chat.voip" || r.Header.Get("apns-push-type") != "voip" || r.Header.Get("apns-priority") != "10" {
					t.Error("wrong VoIP delivery headers")
				}
				jwt := strings.Split(strings.TrimPrefix(r.Header.Get("Authorization"), "bearer "), ".")
				if len(jwt) != 3 {
					t.Error("missing provider JWT")
					w.WriteHeader(400)
					return
				}
				signature, err := base64.RawURLEncoding.DecodeString(jwt[2])
				digest := sha256.Sum256([]byte(jwt[0] + "." + jwt[1]))
				if err != nil || len(signature) != 64 || !ecdsa.Verify(&p.privateKey.PublicKey, digest[:], new(big.Int).SetBytes(signature[:32]), new(big.Int).SetBytes(signature[32:])) {
					t.Error("VoIP JWT signature failed verification")
				}
				var payload map[string]any
				if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
					t.Error(err)
				}
				if payload["event"] != "rtc.invitation.created" || payload["call_uuid"] != "4f8f9f84-1302-4c40-af80-5d37bb7f3f6c" || payload["event_id"] != "rtc-event" || payload["route_token"] != strings.Repeat("r", 43) {
					t.Error("VoIP invitation route metadata changed")
				}
				aps, _ := payload["aps"].(map[string]any)
				if aps["alert"] != nil || aps["sound"] != nil || aps["content-available"] != float64(1) {
					t.Error("VoIP payload should wake through PushKit")
				}
				for _, key := range []string{"token", "livekit_token", "livekit_url", "rtc_session_id"} {
					if _, ok := payload[key]; ok {
						t.Errorf("unexpected private media field %s", key)
					}
				}
				w.Header().Set("apns-id", "rtc-receipt")
				w.WriteHeader(tc.status)
				if tc.reason != "" {
					_ = json.NewEncoder(w).Encode(map[string]string{"reason": tc.reason})
				}
			}))
			s.EnableHTTP2 = true
			s.StartTLS()
			defer s.Close()
			p = newTestProvider(t, s.URL)
			p.httpClient = s.Client()
			n := provider.Notification{TokenKind: "voip", Token: strings.Repeat("ab", 32), Platform: "ios", Environment: "production", Event: "rtc.invitation.created", CallUUID: "4f8f9f84-1302-4c40-af80-5d37bb7f3f6c", CallExpiresAt: p.now().Add(20 * time.Second).UnixMilli(), ExpiresAt: p.now().Add(20 * time.Second), EventID: "rtc-event", GrantID: "grant", RouteToken: strings.Repeat("r", 43)}
			receipt, err := p.Send(t.Context(), n)
			if tc.status == 200 {
				if err != nil || receipt.MessageID != "rtc-receipt" {
					t.Fatalf("receipt=%v err=%v", receipt, err)
				}
			} else {
				var failure *provider.SendError
				if !errors.As(err, &failure) || failure.Kind != tc.kind {
					t.Fatalf("failure=%v want=%s", err, tc.kind)
				}
			}
			if requests != 1 {
				t.Fatalf("requests=%d", requests)
			}
		})
	}
}
