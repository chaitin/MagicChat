package oidcprovider

import (
	"app/internal/documentformat"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	messageapp "app/internal/application/message"
	"app/internal/auth"
	"app/internal/store"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// Integration identity is the OIDC client ID, not another operator-maintained ID.
type NotificationTarget struct {
	Type string `json:"type"`
	ID   string `json:"id"`
}
type notificationBatchRequest struct {
	Title         string               `json:"title,omitempty"`
	Format        string               `json:"format,omitempty"`
	Source        string               `json:"source,omitempty"`
	MessageType   string               `json:"message_type,omitempty"`
	Content       json.RawMessage      `json:"content,omitempty"`
	IntegrationID string               `json:"integration_id"`
	ResourceID    string               `json:"resource_id"`
	OperationKey  string               `json:"operation_key"`
	Targets       []NotificationTarget `json:"targets"`
}
type notificationTargetResult struct {
	NotificationTarget
	Status     string `json:"status"`
	MessageID  string `json:"message_id,omitempty"`
	Code       string `json:"code,omitempty"`
	Retryable  bool   `json:"retryable"`
	RetryAfter int    `json:"retry_after,omitempty"`
}
type notificationReceipt struct {
	Digest  string
	Results []notificationTargetResult
}

var documentResourceID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)

func validOperationKey(key string) bool {
	return len(key) > 0 && len(key) <= 128 && strings.IndexFunc(key, func(c rune) bool { return c < 33 || c > 126 }) < 0
}

func (s *Service) messageNotifications(w http.ResponseWriter, r *http.Request, deps IntegrationDependencies) func() {
	scope := "messages.documents.send"
	if notificationMessageType(r) != "document" {
		scope = "messages.notifications.send"
	}
	req, ok := s.integrationAuth(w, r, scope, true)
	if !ok {
		return nil
	}
	r.Body = http.MaxBytesReader(w, r.Body, 32<<10)
	var input notificationBatchRequest
	if decodeJSON(r, &input) != nil || (scope == "messages.documents.send" && !documentResourceID.MatchString(input.ResourceID)) || !validOperationKey(input.OperationKey) || len(input.Targets) < 1 || len(input.Targets) > 100 {
		fail(w, 400, "invalid_request")
		return nil
	}
	if scope == "messages.notifications.send" {
		if (input.MessageType != "text" && input.MessageType != "markdown" && input.MessageType != "card") || !validNotificationContent(input.MessageType, input.Content) || input.ResourceID != "" {
			fail(w, 400, "invalid_message")
			return nil
		}
	} else if input.MessageType != "" && input.MessageType != "document" {
		fail(w, 400, "invalid_message")
		return nil
	}
	if scope == "messages.documents.send" {
		if input.Format == "" {
			input.Format = "document"
		}
		input.Format = documentformat.Normalize(input.Format)
		if !validDocumentNotification(input.Title, input.Format, input.Source) || len(input.Content) > 0 {
			fail(w, 400, "invalid_document_content")
			return nil
		}
	}
	if !validDocumentIntegrationID(input.IntegrationID) {
		fail(w, 400, "invalid_request")
		return nil
	}
	if input.IntegrationID != req.GetClient().GetID() {
		fail(w, 403, "integration_mismatch")
		return nil
	}
	// An operation has one canonical key in the body.
	if len(r.Header.Values("Idempotency-Key")) > 0 {
		fail(w, 400, "invalid_idempotency_key")
		return nil
	}
	for _, target := range input.Targets {
		if (target.Type != "user" && target.Type != "group") || !validUUID(target.ID) {
			fail(w, 400, "invalid_request")
			return nil
		}
	}
	slices.SortFunc(input.Targets, func(a, b NotificationTarget) int {
		if cmp := strings.Compare(a.Type, b.Type); cmp != 0 {
			return cmp
		}
		return strings.Compare(a.ID, b.ID)
	})
	input.Targets = slices.Compact(input.Targets)
	encoded, _ := json.Marshal(input)
	digest := auth.HashSessionToken(string(encoded))
	reg, _ := s.Storage.Registration(input.IntegrationID)
	if deps.SendNotification == nil {
		fail(w, 503, "notification_delivery_unavailable")
		return nil
	}
	actor := req.GetSession().GetSubject()
	key := auth.HashSessionToken(input.IntegrationID + "\x00" + actor + "\x00" + input.OperationKey)
	var receipt notificationReceipt
	var callbacks []func()
	var operationFailure *notificationFailure
	// A lock per operation permits unrelated shares to proceed independently,
	// while retries on different replicas still share the same durable receipt.
	var err error
	err = s.Storage.db(r.Context()).Transaction(func(tx *gorm.DB) error {
		initial := notificationReceipt{Digest: digest}
		for _, target := range input.Targets {
			initial.Results = append(initial.Results, notificationTargetResult{NotificationTarget: target, Retryable: true})
		}
		payload, _ := json.Marshal(initial)
		row := store.OIDCRecord{Kind: "integration_notice_batch", Key: key, ClientID: reg.ID, Subject: actor, ParentID: req.GetSession().(*Session).ParentID, Active: true, ExpiresAt: time.Now().UTC().Add(30 * 24 * time.Hour), Payload: string(payload)}
		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&row).Error; err != nil {
			return err
		}
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&row, "kind = ? AND key = ?", "integration_notice_batch", key).Error; err != nil {
			return err
		}
		// Reserve the normalized payload before delivery. Failed target writes
		// roll back separately; retries cannot repurpose an existing operation key.
		workErr := tx.Transaction(func(tx *gorm.DB) error {
			ctx := context.WithValue(r.Context(), transactionKey{}, tx)
			if _, err := s.Authenticate(ctx, bearer(r), scope, true); err != nil {
				return notificationAuthenticationFailure(err)
			}
			if json.Unmarshal([]byte(row.Payload), &receipt) != nil {
				return errors.New("invalid notification receipt")
			}
			if receipt.Digest != digest {
				return &notificationFailure{409, "idempotency_conflict"}
			}
			if len(receipt.Results) != len(input.Targets) {
				return errors.New("incomplete notification receipt")
			}
			for i, result := range receipt.Results {
				if result.NotificationTarget != input.Targets[i] {
					return errors.New("invalid notification target receipt")
				}
			}
			pending := false
			for _, result := range receipt.Results {
				pending = pending || result.Retryable
			}
			if !pending {
				return nil
			}
			for i, target := range input.Targets {
				if !receipt.Results[i].Retryable {
					continue
				}
				result := notificationTargetResult{NotificationTarget: target, Status: "failed"}
				visible, err := s.notificationTarget(ctx, req, target.Type, target.ID)
				if err != nil {
					return err
				}
				if !visible {
					result.Code = "target_unavailable"
					receipt.Results[i] = result
					continue
				}
				if target.Type == "group" {
					var group store.Conversation
					if err := tx.Select("posting_policy").First(&group, "id = ?", target.ID).Error; err != nil {
						return err
					}
					if group.PostingPolicy != store.ConversationPostingPolicyOpen {
						result.Code = "group_muted"
						receipt.Results[i] = result
						continue
					}
				}
				label, _ := documentformat.Label(input.Format, input.Source)
				fields := map[string]string{"type": "card", "title": input.Title, "description": label, "format": input.Format, "url": "/documents/external/" + url.PathEscape(reg.ID) + "/" + input.ResourceID}
				if input.Source != "" {
					fields["source"] = input.Source
				}
				card, _ := json.Marshal(fields)
				command := NotificationCommand{ClientID: reg.ID, ActorID: actor, IdempotencyKey: "oidc:" + auth.HashSessionToken(key+"\x00"+target.Type+"\x00"+target.ID), Body: card, MessageType: input.MessageType}
				if scope == "messages.notifications.send" {
					command.Body = input.Content
				}
				if target.Type == "group" {
					command.ConversationID = target.ID
				} else {
					command.TargetUserID = target.ID
				}
				var sent NotificationResult
				var publish func()
				// Failed target writes are rolled back to a savepoint. Other targets
				// and the terminal/retryable result are committed together.
				err = tx.Transaction(func(targetTx *gorm.DB) error {
					var sendErr error
					sent, publish, sendErr = deps.SendNotification(context.WithValue(ctx, transactionKey{}, targetTx), targetTx, command)
					return sendErr
				})
				if err == nil {
					if sent.MessageID == "" {
						return errors.New("notification sender omitted message ID")
					}
					result.Status, result.MessageID = "sent", sent.MessageID
					if publish != nil {
						callbacks = append(callbacks, publish)
					}
				} else {
					result.Code, result.Retryable, result.RetryAfter = notificationSendFailure(err)
				}
				receipt.Results[i] = result
			}
			if _, err := s.Authenticate(ctx, bearer(r), scope, true); err != nil {
				return notificationAuthenticationFailure(err)
			}
			payload, err = json.Marshal(receipt)
			if err != nil {
				return err
			}
			return tx.Model(&store.OIDCRecord{}).Where("kind = ? AND key = ?", "integration_notice_batch", key).Update("payload", string(payload)).Error
		})
		if errors.As(workErr, &operationFailure) {
			return nil
		}
		return workErr
	})
	if err == nil && operationFailure != nil {
		if operationFailure.status == 401 {
			w.Header().Set("WWW-Authenticate", `Bearer error="invalid_token"`)
		}
		fail(w, operationFailure.status, operationFailure.code)
		return nil
	}
	if err != nil {
		var failure *notificationFailure
		if errors.As(err, &failure) {
			fail(w, failure.status, failure.code)
		} else {
			fail(w, 500, "server_error")
		}
		return nil
	}
	sent, retryAfter := 0, 0
	for _, result := range receipt.Results {
		if result.Status == "sent" {
			sent++
		}
		if result.RetryAfter > 0 && (retryAfter == 0 || result.RetryAfter < retryAfter) {
			retryAfter = result.RetryAfter
		}
	}
	if retryAfter > 0 {
		w.Header().Set("Retry-After", strconv.Itoa(retryAfter))
	}
	writeJSON(w, 200, map[string]any{"sent": sent, "results": receipt.Results})
	if len(callbacks) == 0 {
		return nil
	}
	return func() {
		for _, publish := range callbacks {
			publish()
		}
	}
}

func validDocumentIntegrationID(id string) bool {
	return id != "" && len(id) <= 120 && id != "." && id != ".." && strings.IndexFunc(id, func(c rune) bool {
		return unicode.IsControl(c) || unicode.IsSpace(c) || strings.ContainsRune("/\\?#", c)
	}) < 0
}

type notificationFailure struct {
	status int
	code   string
}

func (e *notificationFailure) Error() string { return e.code }

func notificationAuthenticationFailure(err error) error {
	var storageErr *providerStorageError
	if errors.As(err, &storageErr) {
		return &notificationFailure{503, "temporarily_unavailable"}
	}
	return &notificationFailure{401, "invalid_token"}
}

func notificationSendFailure(err error) (code string, retryable bool, retryAfter int) {
	switch messageapp.ErrorCodeOf(err) {
	case messageapp.CodeForbidden, messageapp.CodeNotFound, messageapp.CodeDirectMessageUnavailable:
		return "target_unavailable", false, 0
	case messageapp.CodeInvalidRequest, messageapp.CodeConflict:
		return "delivery_rejected", false, 0
	case messageapp.CodeRateLimited:
		seconds := 1
		var sendErr *messageapp.Error
		if errors.As(err, &sendErr) && sendErr.RetryAfterSeconds > 0 {
			seconds = sendErr.RetryAfterSeconds
		}
		return "rate_limited", true, seconds
	default:
		return "temporarily_unavailable", true, 1
	}
}

func validDocumentNotification(title, format, source string) bool {
	_, known := documentformat.Label(format, source)
	return known && strings.TrimSpace(title) != "" && utf8.ValidString(title) && utf8.RuneCountInString(title) <= 500 && strings.IndexFunc(title, unicode.IsControl) < 0
}
