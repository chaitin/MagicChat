package httpserver

import (
	"app/internal/application/project"
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"sync"
	"testing"
	"time"

	"app/internal/config"
	"app/internal/realtime"
	"app/internal/store"
)

type uiFixtureTransport struct {
	target    *url.URL
	transport http.RoundTripper
}

func (f uiFixtureTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	clone := r.Clone(r.Context())
	u := *r.URL
	u.Scheme = f.target.Scheme
	u.Host = f.target.Host
	clone.URL = &u
	return f.transport.RoundTrip(clone)
}

// Opt-in local fixture: real login, WebSocket, message and choice routes; no user database.
func TestUIAcceptanceFixture(t *testing.T) {
	ready := os.Getenv("UI_ACCEPTANCE_READY")
	if ready == "" {
		t.Skip("local acceptance fixture is opt-in")
	}
	base, db := newTestRouter(t)
	base.Close()
	cfg := config.Config{Database: config.DatabaseConfig{DSN: "sqlite-test"}, Admin: config.AdminConfig{Password: "fixture-admin"}, Apps: config.AppsConfig{AIAssistantSecret: "fixture-assistant"}, UIMessages: config.DefaultUIMessagesConfig()}
	var objects sync.Map
	storage := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case "PUT":
			data, _ := io.ReadAll(r.Body)
			objects.Store(r.URL.Path, data)
			w.WriteHeader(200)
		case "GET":
			if data, ok := objects.Load(r.URL.Path); ok {
				w.Header().Set("Content-Type", "image/webp")
				w.Write(data.([]byte))
			} else {
				http.NotFound(w, r)
			}
		default:
			w.WriteHeader(204)
		}
	}))
	defer storage.Close()
	cfg.Storage = config.StorageConfig{Provider: "s3", Endpoint: storage.URL, Region: "us-east-1", AccessKeyID: "fixture", SecretAccessKey: "fixture", ForcePathStyle: false, Buckets: config.StorageBucketsConfig{Public: "public", Private: "private", Temporary: "temporary"}, AssetHostnames: config.StorageAssetHostnamesConfig{Public: "127.0.0.1", Private: "127.0.0.1", Temporary: "127.0.0.1"}}
	var bitmap bytes.Buffer
	img := image.NewRGBA(image.Rect(0, 0, 320, 160))
	for y := 0; y < 160; y++ {
		for x := 0; x < 320; x++ {
			img.Set(x, y, color.RGBA{20, 180, 160, 255})
		}
	}
	png.Encode(&bitmap, img)
	source := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		w.Write(bitmap.Bytes())
	}))
	defer source.Close()
	// Only the fixture's HTTP transport maps a public source URL to controlled TLS bytes.
	// Production URL and DNS policy remain active and unchanged.
	previous := uiResourceClient
	defer func() { uiResourceClient = previous }()
	sourceURL, _ := url.Parse(source.URL)
	uiResourceClient = &http.Client{Transport: uiFixtureTransport{sourceURL, source.Client().Transport}, Timeout: 15 * time.Second}
	router := NewRouter(db, cfg)
	var requests sync.Mutex
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Upgrade") == "" {
			requests.Lock()
			defer requests.Unlock()
		}
		w.Header().Set("Access-Control-Allow-Origin", r.Header.Get("Origin"))
		w.Header().Set("Access-Control-Allow-Credentials", "true")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, X-MagicChat-UI-Version, X-Dianbao-Mobile-Session, Authorization")
		if r.Method == "OPTIONS" {
			w.WriteHeader(204)
			return
		}
		router.ServeHTTP(w, r)
	}))
	defer srv.Close()
	now := time.Now()
	owner := insertTestUser(t, db, "ui-owner@example.test", "UI Owner", store.UserStatusActive, now)
	peer := insertTestUser(t, db, "ui-peer@example.test", "UI Peer", store.UserStatusActive, now)
	for _, userID := range []string{owner.ID, peer.ID} {
		if err := project.ProvisionPersonalWorkspace(db, userID, now); err != nil {
			t.Fatal(err)
		}
	}
	app := insertTestApp(t, db, store.App{Name: "UI Acceptance", Enabled: true, Visibility: store.AppVisibilityPublic, ConnectionSecret: "ui-fixture-app-secret"})
	conn := dialAppWebSocket(t, srv, app.ID, app.ConnectionSecret)
	defer conn.Close()
	body := map[string]any{"type": "ui", "blocks": []any{
		map[string]any{"type": "text", "text": "验收正文 **原样** build_test"},
		map[string]any{"type": "image", "url": "https://example.com/fixture.png", "alt": "验收图片"},
		map[string]any{"type": "markdown", "text": "## 发布安排\n正文链接 [查看详情](https://example.com/details)"},
		map[string]any{"type": "row", "items": []any{map[string]any{"type": "link", "title": "文档中心", "url": "https://example.com/docs"}, map[string]any{"type": "button", "title": "查看日历", "url": "https://example.com/calendar"}}},
		map[string]any{"type": "choice", "title": "何时发布？", "selection": "single", "options": []any{map[string]string{"id": "today", "label": "今天"}, map[string]string{"id": "tomorrow", "label": "明天"}}},
	}}
	response := sendAppRequest(t, conn, realtime.Envelope{V: realtime.ProtocolVersion, Kind: realtime.KindRequest, ID: "ui-acceptance-send", Method: appMethodMessageSend, Payload: mustMarshalPayloadForTest(t, map[string]any{"target": map[string]any{"type": "user", "user_id": owner.ID}, "message": body})})
	payload := requireAppSendMessageResponsePayload(t, response)
	value := map[string]any{"url": srv.URL, "email": owner.Email, "password": "test-password", "userId": owner.ID, "peerEmail": peer.Email, "appId": app.ID, "conversationId": payload["conversation"].(map[string]any)["id"], "messageId": payload["message"].(map[string]any)["id"]}
	data, _ := json.Marshal(value)
	if err := os.WriteFile(ready, data, 0600); err != nil {
		t.Fatal(err)
	}
	t.Log("UI acceptance fixture ready")
	deadline := time.NewTimer(45 * time.Minute)
	defer deadline.Stop()
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	for {
		select {
		case <-deadline.C:
			t.Fatal("acceptance timed out")
		case <-tick.C:
			if _, err := os.Stat(ready + ".stop"); err == nil {
				return
			}
		}
	}
}
