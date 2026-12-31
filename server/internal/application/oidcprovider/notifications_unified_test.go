package oidcprovider

import (
	"app/internal/store"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"gorm.io/gorm"
)

func unifiedFixture(t *testing.T) (*integrationFixture, string, string) {
	f := integrationSetup(t)
	f.s.Config.Clients[0].Scopes = append(f.s.Config.Clients[0].Scopes, "messages.notifications.send")
	f.s.Config.Clients[0].ServiceScopes = append(f.s.Config.Clients[0].ServiceScopes, "notifications.events.send", "directory.relationships.check")
	q := authorizeQuery()
	q.Set("scope", strings.Join(f.s.Config.Clients[0].Scopes, " "))
	rec := f.authorize(t, q)
	location, _ := url.Parse(rec.Header().Get("Location"))
	user := f.exchange(t, location.Query().Get("code"))["access_token"].(string)
	machine := tokens(t, f.post(t, "/oidc/token", url.Values{"grant_type": {"client_credentials"}, "scope": {"notifications.events.send directory.relationships.check"}}))["access_token"].(string)
	return f, user, machine
}
func unifiedSend(s *Service, token string, input any, deps IntegrationDependencies) (*httptest.ResponseRecorder, func()) {
	raw, _ := json.Marshal(input)
	req := httptest.NewRequest("POST", "/integrations/v1/notifications", strings.NewReader(string(raw)))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	publish := s.Notifications(rec, req, deps)
	return rec, publish
}
func TestUnifiedTextNotificationsUseCallerContentAndDurableReceipts(t *testing.T) {
	f, user, machine := unifiedFixture(t)
	calls, published := 0, 0
	input := map[string]any{"integration_id": "magicdoc", "operation_key": "text-01", "message_type": "text", "content": map[string]string{"type": "text", "content": "Task completed"}, "targets": []NotificationTarget{{"user", f.other.ID}, {"user", f.other.ID}}}
	deps := IntegrationDependencies{SendNotification: func(_ context.Context, _ *gorm.DB, cmd NotificationCommand) (NotificationResult, func(), error) {
		calls++
		if cmd.ActorID != f.user.ID || cmd.ClientID != "magicdoc" || cmd.MessageType != "text" || !strings.Contains(string(cmd.Body), "Task completed") {
			t.Fatalf("caller identity/content lost: %+v", cmd)
		}
		return NotificationResult{MessageID: "message-1", Created: true}, func() { published++ }, nil
	}}
	rec, publish := unifiedSend(f.s, user, input, deps)
	checkResponse(t, rec, 200)
	if calls != 1 || published != 0 || publish == nil {
		t.Fatal("premature publish or duplicate target")
	}
	publish()
	rec, _ = unifiedSend(f.s, user, input, deps)
	checkResponse(t, rec, 200)
	if calls != 1 || published != 1 {
		t.Fatal("retry resent notification")
	}
	input["content"] = map[string]string{"type": "text", "content": "Changed"}
	rec, _ = unifiedSend(f.s, user, input, deps)
	checkResponse(t, rec, 409)
	rec, _ = unifiedSend(f.s, machine, input, deps)
	checkResponse(t, rec, 401)
}
func TestUnifiedEventNotificationsBindClientKeyAndPayload(t *testing.T) {
	f, user, machine := unifiedFixture(t)
	calls := 0
	unavailable := true
	deps := IntegrationDependencies{ReceiveEvent: func(_ context.Context, _ *gorm.DB, client string, raw json.RawMessage) error {
		calls++
		if client != "magicdoc" {
			t.Fatal("client changed")
		}
		if unavailable {
			return errors.New("temporary")
		}
		return nil
	}}
	input := map[string]any{"integration_id": "magicdoc", "operation_key": "event-1", "message_type": "event", "content": map[string]string{"event_id": "event-1", "event": "incoming"}}
	rec, _ := unifiedSend(f.s, user, input, deps)
	checkResponse(t, rec, 401)
	rec, _ = unifiedSend(f.s, machine, input, deps)
	checkResponse(t, rec, 503)
	input["content"] = map[string]string{"event_id": "event-1", "event": "changed"}
	rec, _ = unifiedSend(f.s, machine, input, deps)
	checkResponse(t, rec, 409)
	input["content"] = map[string]string{"event_id": "event-1", "event": "incoming"}
	unavailable = false
	rec, _ = unifiedSend(f.s, machine, input, deps)
	checkResponse(t, rec, 200)
	rec, _ = unifiedSend(f.s, machine, input, deps)
	checkResponse(t, rec, 200)
	if calls != 2 {
		t.Fatalf("event repeated after success: %d", calls)
	}
	input["integration_id"] = "other"
	rec, _ = unifiedSend(f.s, machine, input, deps)
	checkResponse(t, rec, 403)
}
func TestOIDCRelationshipFactsAreScopedToEachRegisteredParent(t *testing.T) {
	f, _, machine := unifiedFixture(t)
	sid := f.s.SID("magicdoc", f.parent.ID)
	requests := []RelationshipRequest{{Subject: f.user.ID, SID: sid, Operation: "member_ids", ConversationID: f.group.ID}, {Subject: f.other.ID, SID: sid, Operation: "member_ids", ConversationID: f.group.ID}}
	raw, _ := json.Marshal(map[string]any{"checks": requests})
	data := checkResponse(t, integrationRequest(f.s.RelationshipsCheck, "POST", "/integrations/v1/relationships/check", machine, string(raw)), 200)
	items := data["items"].([]any)
	first := items[0].(map[string]any)
	second := items[1].(map[string]any)
	if first["allowed"] != true || len(first["member_ids"].([]any)) != 1 || second["allowed"] != false || second["member_ids"] != nil {
		t.Fatalf("identity isolation failed: %s", raw)
	}
	until, _ := time.Parse(time.RFC3339Nano, first["valid_until"].(string))
	if until.After(time.Now().Add(5 * time.Second)) {
		t.Fatal("lease extended")
	}
	if err := f.db.Model(&store.ConversationMember{}).Where("conversation_id=? AND member_id=?", f.group.ID, f.user.ID).Update("left_at", time.Now()).Error; err != nil {
		t.Fatal(err)
	}
	data = checkResponse(t, integrationRequest(f.s.RelationshipsCheck, "POST", "/integrations/v1/relationships/check", machine, string(raw)), 200)
	if data["items"].([]any)[0].(map[string]any)["allowed"] != false {
		t.Fatal("former member still had group access")
	}
	// A fact endpoint cannot register a resource grant.
	checkResponse(t, integrationRequest(f.s.RelationshipsCheck, "POST", "/integrations/v1/relationships/check", machine, strings.Replace(string(raw), "member_ids", "register_targets", 1)), http.StatusBadRequest)
}

type notificationRejectHTTP struct{ calls int }

func (t *notificationRejectHTTP) RoundTrip(*http.Request) (*http.Response, error) {
	t.calls++
	return nil, errors.New("resource callback must not be called")
}

func TestDocumentNotificationsUseCallerMetadataWithoutResourceHTTP(t *testing.T) {
	f := integrationSetup(t)
	transport := &notificationRejectHTTP{}
	original := http.DefaultTransport
	http.DefaultTransport = transport
	t.Cleanup(func() { http.DefaultTransport = original })
	sends := 0
	deps := IntegrationDependencies{SendNotification: func(_ context.Context, _ *gorm.DB, cmd NotificationCommand) (NotificationResult, func(), error) {
		var card struct{ Title, Description, URL string }
		if err := json.Unmarshal(cmd.Body, &card); err != nil {
			t.Fatal(err)
		}
		if card.Title != "来源服务的标题" || card.URL != "/documents/external/magicdoc/d1" || card.Description != "PDF 文档" {
			t.Fatalf("caller metadata not used: %s", cmd.Body)
		}
		sends++
		return NotificationResult{MessageID: fmt.Sprintf("message-%d", sends)}, nil, nil
	}}
	input := notificationBatchRequest{IntegrationID: "magicdoc", ResourceID: "d1", Title: "来源服务的标题", Format: "pdf", OperationKey: "supplied-document", Targets: []NotificationTarget{{"group", f.group.ID}}}
	rec, _ := sendDocumentBatch(f.s, f.userToken, input, deps)
	checkResponse(t, rec, 200)
	input.MessageType = "document"
	input.OperationKey = "unified-document"
	rec, _ = unifiedSend(f.s, f.userToken, input, deps)
	checkResponse(t, rec, 200)
	if sends != 2 || transport.calls != 0 {
		t.Fatalf("notification required a reverse request: sends=%d calls=%d", sends, transport.calls)
	}
}

func TestDocumentNotificationsRevalidateBeforeCommitWithoutReverseCheck(t *testing.T) {
	for range 1 {
		t.Run("batch", func(t *testing.T) {
			f := integrationSetup(t)
			deps := IntegrationDependencies{SendNotification: func(_ context.Context, tx *gorm.DB, _ NotificationCommand) (NotificationResult, func(), error) {
				if err := tx.Create(&store.OIDCRecord{Kind: "notification-rollback", Key: "write", Payload: "{}", ExpiresAt: time.Now().Add(time.Hour)}).Error; err != nil {
					t.Fatal(err)
				}
				if err := tx.Delete(&store.UserSession{}, "id=?", f.parent.ID).Error; err != nil {
					t.Fatal(err)
				}
				return NotificationResult{MessageID: "uncommitted"}, func() { t.Error("revoked delegation published") }, nil
			}}
			var rec *httptest.ResponseRecorder
			var publish func()
			rec, publish = sendDocumentBatch(f.s, f.userToken, notificationBatchRequest{IntegrationID: "magicdoc", ResourceID: "d1", Title: "Supplied", OperationKey: "revoke", Targets: []NotificationTarget{{"group", f.group.ID}}}, deps)
			checkResponse(t, rec, 401)
			if publish != nil {
				t.Fatal("uncommitted notification had a publication")
			}
			var count int64
			if err := f.db.Model(&store.OIDCRecord{}).Where("kind='notification-rollback'").Count(&count).Error; err != nil || count != 0 {
				t.Fatal("failed notification left committed writes", count, err)
			}
		})
	}
}

func TestEventMessagesRequireActorBoundToClientsRegisteredSession(t *testing.T) {
	f, _, machine := unifiedFixture(t)
	calls := 0
	deps := IntegrationDependencies{ReceiveEvent: func(ctx context.Context, tx *gorm.DB, client string, raw json.RawMessage) error { calls++; return nil }}
	input := func(actor, key string) map[string]any {
		return map[string]any{"integration_id": "magicdoc", "operation_key": key, "message_type": "event", "content": map[string]any{"payload": map[string]any{"notification": map[string]any{"actor_id": actor, "actor_sid": f.s.SID("magicdoc", f.parent.ID)}}}}
	}
	rec, _ := unifiedSend(f.s, machine, input(f.other.ID, "foreign"), deps)
	checkResponse(t, rec, 200)
	if calls != 0 {
		t.Fatal("foreign actor accepted")
	}
	rec, _ = unifiedSend(f.s, machine, input(f.user.ID, "bound"), deps)
	checkResponse(t, rec, 200)
	if calls != 1 {
		t.Fatal("verified actor not accepted")
	}
	deps.ReceiveEvent = func(ctx context.Context, tx *gorm.DB, client string, raw json.RawMessage) error {
		if err := tx.Create(&store.OIDCRecord{Kind: "actor-atomic", Key: "write", Payload: "{}", ExpiresAt: time.Now().Add(time.Hour)}).Error; err != nil {
			return err
		}
		return tx.Delete(&store.UserSession{}, "id=?", f.parent.ID).Error
	}
	rec, _ = unifiedSend(f.s, machine, input(f.user.ID, "revoked-during-write"), deps)
	checkResponse(t, rec, 503)
	var count int64
	if err := f.db.Model(&store.OIDCRecord{}).Where("kind='actor-atomic'").Count(&count).Error; err != nil || count != 0 {
		t.Fatal("revoked actor committed partial writes", count, err)
	}
}
