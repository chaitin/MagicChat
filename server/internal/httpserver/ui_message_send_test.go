package httpserver

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"app/internal/appconnection"
	appapp "app/internal/application/app"
	messageapp "app/internal/application/message"
	"app/internal/config"
	"app/internal/realtime"
	"app/internal/store"
	"app/internal/uimessage"
	"github.com/google/uuid"
)

func TestUISendDurableReplayAndCachedAuthorization(t *testing.T) {
	httpServer, db := newTestRouter(t)
	defer httpServer.Close()
	user := insertTestUser(t, db, "ui-recipient@example.com", "Recipient", store.UserStatusActive, time.Now())
	app := insertTestApp(t, db, store.App{ID: uuid.NewString(), Name: "UI app", Enabled: true, Visibility: store.AppVisibilityPublic})
	cfg := config.Config{UIMessages: config.DefaultUIMessagesConfig()}
	cfg.UIMessages.Enabled = true
	s := &Server{db: db, cfg: cfg, apps: appapp.NewService(appapp.Dependencies{DB: db}), messages: messageapp.NewService(messageapp.Dependencies{DB: db})}
	raw, _ := json.Marshal(map[string]any{"target": map[string]any{"type": "user", "user_id": user.ID}, "message": map[string]any{"type": "ui", "blocks": []any{map[string]any{"type": "text", "text": "内容 **原样**"}, map[string]any{"type": "button", "title": "详情", "url": "https://example.com"}}}})
	request := realtime.Envelope{ID: uuid.NewString(), Method: "message.send", Payload: raw}
	manager := func() *appconnection.Manager {
		return appconnection.NewManager(appconnection.Options{RequestHandler: s.handleAppRequest, RevalidateResponse: s.revalidateUIResponse})
	}
	firstManager := manager()
	first := firstManager.HandleRequest(app.ID, request)
	if first.Error != nil {
		t.Fatalf("send: %+v", first.Error)
	}
	var response appSendMessageResponse
	if err := json.Unmarshal(first.Payload, &response); err != nil {
		t.Fatal(err)
	}
	if !response.Created || response.Message.ID == "" {
		t.Fatalf("first response %+v", response)
	}
	if _, err := uimessage.ParseStored(response.Message.Body); err != nil {
		t.Fatal(err)
	}
	replay := manager().HandleRequest(app.ID, request)
	var second appSendMessageResponse
	_ = json.Unmarshal(replay.Payload, &second)
	if replay.Error != nil || second.Message.ID != response.Message.ID {
		t.Fatalf("durable replay %+v", replay)
	}
	conflictRequest := request
	conflictRequest.Payload = append(append([]byte{}, raw...), byte(' '))
	if err := manager().HandleRequest(app.ID, conflictRequest).Error; err == nil || err.Code != "request_id_conflict" {
		t.Fatalf("fingerprint conflict %+v", err)
	}
	conflictRequest = request
	conflictRequest.Method = "apps.get"
	if err := manager().HandleRequest(app.ID, conflictRequest).Error; err == nil || err.Code != "request_id_conflict" {
		t.Fatalf("method conflict %+v", err)
	}
	if err := db.Model(&store.App{}).Where("id=?", app.ID).Update("enabled", false).Error; err != nil {
		t.Fatal(err)
	}
	if err := firstManager.HandleRequest(app.ID, request).Error; err == nil || err.Code != "forbidden" {
		t.Fatalf("cached disabled app %+v", err)
	}
	db.Model(&store.App{}).Where("id=?", app.ID).Update("enabled", true)
	if err := firstManager.HandleRequest(app.ID, request).Error; err != nil {
		t.Fatalf("restored replay %+v", err)
	}
	db.Model(&store.Message{}).Where("id=?", response.Message.ID).Update("revoked_at", time.Now())
	if err := firstManager.HandleRequest(app.ID, request).Error; err == nil {
		t.Fatal("cache exposed revoked body")
	}
	db.Where("id=?", response.Message.ID).Delete(&store.Message{})
	if err := manager().HandleRequest(app.ID, request).Error; err == nil {
		t.Fatal("deleted success identity recreated")
	}
	var count int64
	db.Model(&store.Message{}).Where("sender_id=?", app.ID).Count(&count)
	if count != 0 {
		t.Fatal("replay created a new message")
	}
}
func TestUIIngestionAdmissionIsSharedAndFailuresConsumeBudget(t *testing.T) {
	h, db := newTestRouter(t)
	defer h.Close()
	cfg := config.Config{UIMessages: config.DefaultUIMessagesConfig()}
	cfg.UIMessages.RequestBurst = 1
	one, two := &Server{db: db, cfg: cfg}, &Server{db: db, cfg: cfg}
	appID := uuid.NewString()
	body := uimessage.Body{Type: "ui", Blocks: []uimessage.Block{{Type: "image", URL: "https://example.com/image.png", Alt: "image"}}}
	release, err := one.acquireUIIngestion(context.Background(), appID, body)
	if err != nil {
		t.Fatal(err)
	}
	release() // the attempted fetch failed: no rate or byte refund.
	_, err = two.acquireUIIngestion(context.Background(), appID, body)
	var limited appRequestFailure
	if !errors.As(err, &limited) || limited.Code != "rate_limited" || limited.RetryAfterSeconds < 1 {
		t.Fatalf("shared budget: %v", err)
	}
	var leases int64
	db.Model(&store.UIIngestLease{}).Count(&leases)
	if leases != 0 {
		t.Fatal("execution lease leaked")
	}
}
