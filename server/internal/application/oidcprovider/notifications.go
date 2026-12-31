package oidcprovider

import (
	"app/internal/auth"
	"app/internal/store"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"
	"unicode/utf8"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func notificationMessageType(r *http.Request) string {
	raw, err := io.ReadAll(r.Body)
	if err != nil {
		return ""
	}
	r.Body = io.NopCloser(bytes.NewReader(raw))
	var v struct {
		Type string `json:"message_type"`
	}
	_ = json.Unmarshal(raw, &v)
	return v.Type
}
func validNotificationContent(kind string, raw json.RawMessage) bool {
	if len(raw) == 0 || len(raw) > 16<<10 || !utf8.Valid(raw) {
		return false
	}
	var value map[string]json.RawMessage
	if json.Unmarshal(raw, &value) != nil {
		return false
	}
	var actual string
	if json.Unmarshal(value["type"], &actual) != nil || actual != kind {
		return false
	}
	// Text is finalized by the normal message processor; cards retain the same
	// URL/content validation as any other application message.
	return true
}
func (s *Service) Notifications(w http.ResponseWriter, r *http.Request, deps IntegrationDependencies) func() {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	kind := notificationMessageType(r)
	if kind != "event" {
		return s.messageNotifications(w, r, deps)
	}
	req, ok := s.integrationAuth(w, r, "notifications.events.send", false)
	if !ok {
		return nil
	}
	var body struct {
		IntegrationID string          `json:"integration_id"`
		OperationKey  string          `json:"operation_key"`
		MessageType   string          `json:"message_type"`
		Content       json.RawMessage `json:"content"`
	}
	if decodeJSON(r, &body) != nil || body.MessageType != "event" || !validOperationKey(body.OperationKey) || len(body.Content) == 0 {
		fail(w, 400, "invalid_request")
		return nil
	}
	if body.IntegrationID != req.GetClient().GetID() {
		fail(w, 403, "integration_mismatch")
		return nil
	}
	if deps.ReceiveEvent == nil {
		fail(w, 503, "event_delivery_unavailable")
		return nil
	}
	db := s.Storage.db(r.Context())
	key := auth.HashSessionToken("event:" + body.IntegrationID + ":" + body.OperationKey)
	compact := new(bytes.Buffer)
	if err := json.Compact(compact, body.Content); err != nil {
		fail(w, 400, "invalid_request")
		return nil
	}
	digest := auth.HashSessionToken(compact.String())
	type receipt struct {
		Digest    string
		Completed bool
	}
	initial, _ := json.Marshal(receipt{Digest: digest})
	row := store.OIDCRecord{Kind: "integration_event_notice", Key: key, ClientID: body.IntegrationID, Active: true, ExpiresAt: time.Now().UTC().Add(30 * 24 * time.Hour), Payload: string(initial)}
	if err := db.Clauses(clause.OnConflict{DoNothing: true}).Create(&row).Error; err != nil {
		fail(w, 503, "temporarily_unavailable")
		return nil
	}
	if err := db.Clauses(clause.Locking{Strength: "UPDATE"}).First(&row, "kind=? AND key=?", "integration_event_notice", key).Error; err != nil {
		fail(w, 503, "temporarily_unavailable")
		return nil
	}
	var saved receipt
	if json.Unmarshal([]byte(row.Payload), &saved) != nil {
		fail(w, 503, "temporarily_unavailable")
		return nil
	}
	if saved.Digest != digest {
		fail(w, 409, "idempotency_conflict")
		return nil
	}
	var notification struct {
		Payload struct {
			Notification *struct {
				ActorID  string `json:"actor_id"`
				ActorSID string `json:"actor_sid"`
			} `json:"notification"`
		} `json:"payload"`
	}
	if json.Unmarshal(body.Content, &notification) != nil {
		fail(w, 400, "invalid_request")
		return nil
	}
	validateActor := func(ctx context.Context) (bool, error) {
		actor := notification.Payload.Notification
		if actor == nil {
			return true, nil
		}
		check := sessionCheck{Subject: actor.ActorID, SID: actor.ActorSID}
		valid, err := s.checkedSessions(ctx, body.IntegrationID, []sessionCheck{check}, time.Now().UTC())
		_, ok := valid[check]
		return ok, err
	}
	if !saved.Completed {
		if err := db.Transaction(func(tx *gorm.DB) error {
			ctx := context.WithValue(r.Context(), transactionKey{}, tx)
			valid, err := validateActor(ctx)
			if err != nil {
				return err
			}
			if !valid {
				return nil
			}
			if err := deps.ReceiveEvent(ctx, tx, body.IntegrationID, body.Content); err != nil {
				return err
			}
			if _, err := s.Authenticate(ctx, bearer(r), "notifications.events.send", false); err != nil {
				return err
			}
			valid, err = validateActor(ctx)
			if err != nil {
				return err
			}
			if !valid {
				return errors.New("event actor revoked")
			}
			return nil
		}); err != nil {
			fail(w, 503, "event_delivery_unavailable")
			return nil
		}
		saved.Completed = true
		raw, _ := json.Marshal(saved)
		if err := db.Model(&row).Update("payload", string(raw)).Error; err != nil {
			fail(w, 503, "temporarily_unavailable")
			return nil
		}
	}
	writeJSON(w, 200, map[string]any{"accepted": true, "operation_key": body.OperationKey})
	return nil
}
