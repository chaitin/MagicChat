package oidcprovider

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	messageapp "app/internal/application/message"
	"app/internal/store"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

func sendDocumentBatch(s *Service, token string, input notificationBatchRequest, deps IntegrationDependencies) (*httptest.ResponseRecorder, func()) {
	input.MessageType = "document"
	data, _ := json.Marshal(input)
	r := httptest.NewRequest("POST", "https://chat.example/integrations/v1/notifications", strings.NewReader(string(data)))
	r.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	return w, s.Notifications(w, r, deps)
}
func TestNotificationBatchCanonicalRetriesRetainPerTargetResults(t *testing.T) {
	f := integrationSetup(t)
	if err := f.db.Model(&store.Conversation{}).Where("id = ?", f.group.ID).Update("posting_policy", store.ConversationPostingPolicyMuted).Error; err != nil {
		t.Fatal(err)
	}
	input := notificationBatchRequest{Title: "Trusted document", Format: "document", IntegrationID: "magicdoc", ResourceID: "d1", OperationKey: "share-01", Targets: []NotificationTarget{{"user", f.other.ID}, {"group", f.group.ID}, {"user", f.user.ID}, {"user", f.other.ID}}}
	calls := map[string]int{}
	published := 0
	deps := IntegrationDependencies{SendNotification: func(_ context.Context, tx *gorm.DB, cmd NotificationCommand) (NotificationResult, func(), error) {
		if cmd.ClientID != "magicdoc" || cmd.ActorID != f.user.ID || cmd.ConversationID != "" {
			t.Fatalf("invalid sender: %#v", cmd)
		}
		var card struct{ Title, URL string }
		if json.Unmarshal(cmd.Body, &card) != nil || card.Title != "Trusted document" || card.URL != "/documents/external/magicdoc/d1" {
			t.Fatalf("untrusted card: %s", cmd.Body)
		}
		calls[cmd.TargetUserID]++
		if err := tx.Create(&store.OIDCRecord{Kind: "batch-test-write", Key: cmd.TargetUserID, Payload: "{}", ExpiresAt: time.Now().Add(time.Hour)}).Error; err != nil {
			return NotificationResult{}, nil, err
		}
		if cmd.TargetUserID == f.other.ID && calls[f.other.ID] == 1 {
			return NotificationResult{}, nil, &messageapp.Error{Code: messageapp.CodeRateLimited, RetryAfterSeconds: 7}
		}
		return NotificationResult{MessageID: "message-" + cmd.TargetUserID, Created: true}, func() { published++ }, nil
	}}
	w, publish := sendDocumentBatch(f.s, f.userToken, input, deps)
	first := checkResponse(t, w, 200)
	if first["sent"] != float64(1) || len(first["results"].([]any)) != 3 || w.Header().Get("Retry-After") != "7" {
		t.Fatalf("partial batch: %s", w.Body.String())
	}
	if published != 0 || publish == nil {
		t.Fatal("publication did not wait for commit")
	}
	publish()
	var n int64
	if err := f.db.Model(&store.OIDCRecord{}).Where("kind = ?", "batch-test-write").Count(&n).Error; err != nil || n != 1 {
		t.Fatalf("failed target writes persisted: %d %v", n, err)
	}
	// A permanent failure stays final for this operation, even if the group later changes.
	if err := f.db.Model(&store.Conversation{}).Where("id = ?", f.group.ID).Update("posting_policy", store.ConversationPostingPolicyOpen).Error; err != nil {
		t.Fatal(err)
	}
	input.Targets = []NotificationTarget{{"group", f.group.ID}, {"user", f.user.ID}, {"user", f.other.ID}}
	w, publish = sendDocumentBatch(f.s, f.userToken, input, deps)
	second := checkResponse(t, w, 200)
	if second["sent"] != float64(2) || publish == nil {
		t.Fatalf("retry: %s", w.Body.String())
	}
	publish()
	// A new provider instance must recover the same receipt without another send.
	service, err := New(f.db, f.s.Config)
	if err != nil {
		t.Fatal(err)
	}
	w, publish = sendDocumentBatch(service, f.userToken, input, deps)
	third := checkResponse(t, w, 200)
	if third["sent"] != float64(2) || publish != nil || published != 2 || calls[f.user.ID] != 1 || calls[f.other.ID] != 2 {
		t.Fatalf("duplicate retry: %s sends=%v published=%d", w.Body.String(), calls, published)
	}
	results := third["results"].([]any)
	if results[0].(map[string]any)["code"] != "group_muted" || results[0].(map[string]any)["retryable"] != false {
		t.Fatalf("lost permanent result: %v", results[0])
	}
	input.ResourceID = "other"
	w, _ = sendDocumentBatch(f.s, f.userToken, input, deps)
	checkResponse(t, w, 409)

}

func TestNotificationBatchValidatesCallerMetadataAndIdentity(t *testing.T) {
	f := integrationSetup(t)
	sends := 0
	deps := IntegrationDependencies{SendNotification: func(context.Context, *gorm.DB, NotificationCommand) (NotificationResult, func(), error) {
		sends++
		return NotificationResult{MessageID: "one"}, nil, nil
	}}
	input := notificationBatchRequest{IntegrationID: "magicdoc", ResourceID: "d1", OperationKey: "metadata", Targets: []NotificationTarget{{"group", f.group.ID}}}
	for _, tc := range []struct{ title, format string }{{"", "document"}, {"title\n", "document"}, {"title", "unknown"}, {strings.Repeat("x", 501), "document"}} {
		input.Title, input.Format = tc.title, tc.format
		w, _ := sendDocumentBatch(f.s, f.userToken, input, deps)
		checkResponse(t, w, 400)
	}
	if sends != 0 {
		t.Fatal("invalid metadata sent")
	}
	input.Title, input.Format = "Supplied title", "pdf"
	w, _ := sendDocumentBatch(f.s, f.userToken, input, deps)
	checkResponse(t, w, 200)
	input.Title = "changed"
	w, _ = sendDocumentBatch(f.s, f.userToken, input, deps)
	checkResponse(t, w, 409)
	input.Title = "Supplied title"
	input.Format = "document"
	w, _ = sendDocumentBatch(f.s, f.userToken, input, deps)
	checkResponse(t, w, 409)
	input.IntegrationID = "another-client"
	w, _ = sendDocumentBatch(f.s, f.userToken, input, deps)
	checkResponse(t, w, 403)
	input.IntegrationID = "magicdoc"
	w, _ = sendDocumentBatch(f.s, f.machineToken, input, deps)
	checkResponse(t, w, 401)
}

func TestNotificationBatchBoundariesAndDelegationRevocation(t *testing.T) {
	f := integrationSetup(t)
	deps := IntegrationDependencies{SendNotification: func(context.Context, *gorm.DB, NotificationCommand) (NotificationResult, func(), error) {
		return NotificationResult{MessageID: "one"}, nil, nil
	}}
	input := notificationBatchRequest{Title: "Trusted document", Format: "document", IntegrationID: "magicdoc", ResourceID: "d1", OperationKey: "boundaries"}
	for _, n := range []int{0, 1, 100, 101} {
		input.Targets = make([]NotificationTarget, n)
		for i := range input.Targets {
			input.Targets[i] = NotificationTarget{"group", f.group.ID}
		}
		w, _ := sendDocumentBatch(f.s, f.userToken, input, deps)
		status := 200
		if n == 0 || n > 100 {
			status = 400
		}
		checkResponse(t, w, status)
	}
	input.Targets = []NotificationTarget{{"group", f.group.ID}}
	// A receipt is never an alternate authentication credential after logout.
	if err := f.db.Delete(&store.UserSession{}, "id = ?", f.parent.ID).Error; err != nil {
		t.Fatal(err)
	}
	w, _ := sendDocumentBatch(f.s, f.userToken, input, deps)
	checkResponse(t, w, 401)
}

func TestNotificationBatchSendsOneHundredDistinctTargetsOnce(t *testing.T) {
	f := integrationSetup(t)
	input := notificationBatchRequest{Title: "Trusted document", Format: "document", IntegrationID: "magicdoc", ResourceID: "d1", OperationKey: "full-batch"}
	users := make([]store.User, 100)
	for i := range users {
		id := uuid.NewString()
		users[i] = store.User{ID: id, Name: "Recipient", Email: id + "@example.test", Status: store.UserStatusActive}
		input.Targets = append(input.Targets, NotificationTarget{"user", id})
	}
	if err := f.db.CreateInBatches(users, 100).Error; err != nil {
		t.Fatal(err)
	}
	keys := map[string]bool{}
	deps := IntegrationDependencies{SendNotification: func(_ context.Context, _ *gorm.DB, cmd NotificationCommand) (NotificationResult, func(), error) {
		if keys[cmd.IdempotencyKey] {
			t.Fatal("target idempotency key reused")
		}
		keys[cmd.IdempotencyKey] = true
		return NotificationResult{MessageID: "message-" + cmd.TargetUserID}, nil, nil
	}}
	w, _ := sendDocumentBatch(f.s, f.userToken, input, deps)
	data := checkResponse(t, w, 200)
	if data["sent"] != float64(100) || len(data["results"].([]any)) != 100 {
		t.Fatalf("full batch: %s", w.Body.String())
	}
	for i, j := 0, len(input.Targets)-1; i < j; i, j = i+1, j-1 {
		input.Targets[i], input.Targets[j] = input.Targets[j], input.Targets[i]
	}
	w, _ = sendDocumentBatch(f.s, f.userToken, input, deps)
	checkResponse(t, w, 200)
	if len(keys) != 100 {
		t.Fatal("full batch retry created duplicate messages")
	}
}

func TestNotificationRejectsRemovedSingleTargetFormat(t *testing.T) {
	f := integrationSetup(t)
	req := httptest.NewRequest("POST", "/integrations/v1/notifications", strings.NewReader(`{"message_type":"document","target_type":"group","target_id":"`+f.group.ID+`","resource_id":"d1","title":"Old","url":"https://docs.example/studio/docs/d1"}`))
	req.Header.Set("Authorization", "Bearer "+f.userToken)
	rec := httptest.NewRecorder()
	f.s.Notifications(rec, req, IntegrationDependencies{})
	checkResponse(t, rec, 400)
}

func TestPostgresNotificationBatchConcurrentRetries(t *testing.T) {
	f := integrationSetup(t)
	if f.db.Dialector.Name() != "postgres" {
		t.Skip("PostgreSQL only")
	}
	pool, _ := f.db.DB()
	pool.SetMaxOpenConns(8)
	pool.SetMaxIdleConns(8)
	var sends, publishes atomic.Int32
	deps := IntegrationDependencies{SendNotification: func(context.Context, *gorm.DB, NotificationCommand) (NotificationResult, func(), error) {
		sends.Add(1)
		return NotificationResult{MessageID: "one"}, func() { publishes.Add(1) }, nil
	}}
	input := notificationBatchRequest{Title: "Trusted document", Format: "document", IntegrationID: "magicdoc", ResourceID: "d1", OperationKey: "concurrent", Targets: []NotificationTarget{{"group", f.group.ID}}}
	start := make(chan struct{})
	results := make(chan error, 4)
	for i := 0; i < 4; i++ {
		go func() {
			<-start
			w, publish := sendDocumentBatch(f.s, f.userToken, input, deps)
			if w.Code != 200 {
				results <- fmt.Errorf("%d %s", w.Code, w.Body.String())
				return
			}
			if publish != nil {
				publish()
			}
			results <- nil
		}()
	}
	close(start)
	for i := 0; i < 4; i++ {
		if err := <-results; err != nil {
			t.Fatal(err)
		}
	}
	if sends.Load() != 1 || publishes.Load() != 1 {
		t.Fatalf("duplicate delivery: sends=%d publishes=%d", sends.Load(), publishes.Load())
	}
}

func TestDocumentNotificationFormatsRetainPresentationMetadata(t *testing.T) {
	f := integrationSetup(t)
	for _, tc := range []struct{ format, source, label string }{
		{"rich", "native", "在线文档"}, {"xlsx", "native", "在线表格"}, {"pptx", "native", "在线幻灯片"},
		{"docx", "upload", "Word 文档"}, {"xlsx", "upload", "Excel 表格"}, {"pptx", "upload", "PowerPoint 演示文稿"},
		{"md", "", "Markdown 文档"}, {"pdf", "", "PDF 文档"},
	} {
		t.Run(tc.format+tc.source, func(t *testing.T) {
			sends := 0
			deps := IntegrationDependencies{SendNotification: func(_ context.Context, _ *gorm.DB, cmd NotificationCommand) (NotificationResult, func(), error) {
				var card map[string]string
				if err := json.Unmarshal(cmd.Body, &card); err != nil {
					t.Fatal(err)
				}
				if card["format"] != tc.format || card["source"] != tc.source || card["description"] != tc.label {
					t.Fatalf("incorrect card: %s", cmd.Body)
				}
				sends++
				return NotificationResult{MessageID: "format-message"}, nil, nil
			}}
			input := notificationBatchRequest{MessageType: "document", IntegrationID: "magicdoc", ResourceID: "d1", Title: "共享文件", Format: tc.format, Source: tc.source, OperationKey: "format-" + tc.format + tc.source, Targets: []NotificationTarget{{"group", f.group.ID}}}
			rec, _ := unifiedSend(f.s, f.userToken, input, deps)
			checkResponse(t, rec, 200)
			rec, _ = unifiedSend(f.s, f.userToken, input, deps)
			checkResponse(t, rec, 200)
			if sends != 1 {
				t.Fatal("retry repeated a successful notification")
			}
			input.Source = "native"
			if tc.source == "native" {
				input.Source = "upload"
			}
			rec, _ = unifiedSend(f.s, f.userToken, input, deps)
			checkResponse(t, rec, 409)
		})
	}
}
