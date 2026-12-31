package httpserver

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"

	uiapp "app/internal/application/uimessages"
	"app/internal/infrastructure/uimedia"
	"app/internal/realtime"
	"app/internal/store"
)

func (s *Server) uiMessages() *uiapp.Service {
	return uiapp.NewService(uiapp.Dependencies{DB: s.db, Config: s.cfg.UIMessages, Apps: s.apps, Messages: s.messages, Files: s.files, Resources: uimedia.Resources{Client: uiResourceClient}})
}
func mapUIFailure(err error) error {
	if err == nil {
		return nil
	}
	var failure uiapp.Error
	if errors.As(err, &failure) {
		return appRequestFailure{Code: failure.Code, Message: failure.Message, RetryAfterSeconds: failure.RetryAfterSeconds}
	}
	return mapMessageApplicationErrorForApp(err)
}
func isUISend(request realtime.Envelope) bool {
	if request.Method != appMethodMessageSend {
		return false
	}
	var payload struct {
		Message struct {
			Type string `json:"type"`
		} `json:"message"`
	}
	return json.Unmarshal(request.Payload, &payload) == nil && payload.Message.Type == "ui"
}
func uiRequestFingerprint(r realtime.Envelope) string {
	hash := sha256.New()
	_, _ = hash.Write([]byte(r.Method))
	_, _ = hash.Write([]byte{0})
	_, _ = hash.Write(r.Payload)
	return hex.EncodeToString(hash.Sum(nil))
}

func uiResponse(result uiapp.Result) appSendMessageResponse {
	message, conversation := result.Message, result.Conversation
	reply, senderID := "", ""
	if message.SenderID != nil {
		senderID = *message.SenderID
	}
	if message.ReplyToMessageID != nil {
		reply = *message.ReplyToMessageID
	}
	return appSendMessageResponse{
		Created:      result.Created,
		Conversation: appMessageConversationPayload{ID: conversation.ID, Name: conversation.Name, Type: conversation.Kind},
		Message:      appMessagePayload{Body: message.Body, CreatedAt: message.CreatedAt, ID: message.ID, ReplyToMessageID: reply, Seq: message.Seq, Summary: message.Summary, Sender: &appMessageSenderPayload{ID: senderID, Type: message.SenderType}},
	}
}
func (s *Server) replayUISend(appID string, record store.AppUISendRequest) (appSendMessageResponse, error) {
	result, err := s.uiMessages().Replay(context.Background(), appID, record)
	if err != nil {
		return appSendMessageResponse{}, mapUIFailure(err)
	}
	return uiResponse(result), nil
}
func (s *Server) handleAppSendUIMessage(appID string, request realtime.Envelope, req appSendMessageRequest) (appSendMessageResponse, error) {
	target, err := normalizeAppSendMessageTarget(req)
	if err != nil {
		return appSendMessageResponse{}, err
	}
	result, err := s.uiMessages().Send(context.Background(), uiapp.SendCommand{AppID: appID, RequestID: request.ID, Fingerprint: uiRequestFingerprint(request), TargetType: target.Type, ConversationID: target.ConversationID, UserID: target.UserID, ReplyToMessageID: req.ReplyToMessageID, Body: req.Message})
	if err != nil {
		return appSendMessageResponse{}, mapUIFailure(err)
	}
	return uiResponse(result), nil
}

// Called after cache hits AND merged waits. Only identities are reusable; the
// cached envelope is never authority for returning a UI body or attachments.
func (s *Server) revalidateUIResponse(appID string, request realtime.Envelope, response realtime.Envelope) realtime.Envelope {
	if !isUISend(request) || response.Error != nil {
		return response
	}
	record, err := s.uiMessages().Lookup(context.Background(), appID, request.ID)
	if err != nil {
		return appRequestErrorResponse(request.ID, err)
	}
	if record.Fingerprint != uiRequestFingerprint(request) {
		return realtime.NewErrorResponse(request.ID, "request_id_conflict", "请求 ID 已被不同请求使用")
	}
	fresh, err := s.replayUISend(appID, record)
	if err != nil {
		return appRequestErrorResponse(request.ID, err)
	}
	var prior appSendMessageResponse
	if json.Unmarshal(response.Payload, &prior) == nil {
		fresh.Created = prior.Created
	}
	return realtime.NewResponse(request.ID, fresh)
}

func (s *Server) checkUISendFingerprint(appID string, request realtime.Envelope) error {
	return mapUIFailure(s.uiMessages().CheckFingerprint(context.Background(), appID, request.ID, uiRequestFingerprint(request)))
}
