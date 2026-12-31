package httpserver

import (
	"context"
	"encoding/json"
	"log/slog"

	messageapp "app/internal/application/message"
	"app/internal/realtime"
	"app/internal/store"
)

func (s *Server) PublishMessageCreated(ctx context.Context, deliveries []messageapp.Delivery) {
	mutedTargets := s.loadDeliveryNotificationMutedTargets(ctx, deliveries)
	for _, delivery := range deliveries {
		muted := mutedTargets[notificationTargetKey(delivery.Message.ConversationID, delivery.UserID)]
		s.realtime.SendToUsers(
			[]string{delivery.UserID},
			realtimeMessageCreatedEvent(legacyMessageResponse(delivery.Message), muted),
		)
	}
}

func (s *Server) PublishSharedMessageCreated(ctx context.Context, userIDs []string, message messageapp.Message) {
	mutedTargets := s.loadNotificationMutedTargets(ctx, message.ConversationID, userIDs)
	for _, userID := range userIDs {
		muted := mutedTargets[userID]
		s.realtime.SendToUsers(
			[]string{userID},
			realtimeMessageCreatedEvent(legacyMessageResponse(message), muted),
		)
	}
}

func withConversationChange(legacy realtime.Envelope, change store.ConversationEvent) realtime.Envelope {
	if change.Seq == 0 {
		return legacy
	}
	payload := struct {
		MessageID  string `json:"message_id"`
		MessageSeq int64  `json:"message_seq"`
		Revision   *int64 `json:"revision,omitempty"`
		RevokedBy  string `json:"revoked_by,omitempty"`
		RevokedAt  string `json:"revoked_at,omitempty"`
	}{MessageID: change.MessageID, MessageSeq: change.MessageSeq, Revision: change.Revision}
	if change.EventType == store.EventMessageRevoked {
		_ = json.Unmarshal(change.Payload, &payload)
	}
	return legacy.WithV2("conversation_event", change.EventType, change.ConversationID, change.Seq, payload)
}

func (s *Server) PublishMessageUpdated(_ context.Context, deliveries []messageapp.Delivery) {
	for _, delivery := range deliveries {
		s.realtime.SendToUsers(
			[]string{delivery.UserID},
			withConversationChange(realtimeMessageUpdatedEvent(legacyMessageResponse(delivery.Message)), delivery.Change),
		)
	}
}

func (s *Server) PublishMembersMentioned(_ context.Context, userIDs []string, conversationID string, seq int64) {
	if len(userIDs) == 0 {
		return
	}
	s.realtime.SendToUsers(userIDs, realtimeConversationMemberMentionedEvent(conversationID, seq))
}

func (s *Server) PublishMembersChoiceReceived(_ context.Context, userIDs []string, conversationID string, seq int64) {
	if len(userIDs) == 0 {
		return
	}
	s.realtime.SendToUsers(userIDs, realtimeConversationMemberChoiceReceivedEvent(conversationID, seq))
}

func (s *Server) PublishMessageChoiceUpdated(_ context.Context, userIDs []string, event messageapp.ChoiceUpdatedEvent) {
	if len(userIDs) == 0 {
		return
	}
	if event.MyChoiceVersion != nil {
		// This is a private hint: never attach a public conversation event sequence,
		// answer IDs, actor identity or public response counts.
		s.realtime.SendToUsers(userIDs, realtime.NewEvent("message.ui_choice_updated", struct {
			ConversationID  string `json:"conversation_id"`
			MessageID       string `json:"message_id"`
			MyChoiceVersion int64  `json:"my_choice_version"`
		}{event.ConversationID, event.MessageID, *event.MyChoiceVersion}))
		return
	}
	s.realtime.SendToUsers(userIDs, withConversationChange(realtimeMessageChoiceUpdatedEvent(event), event.Change))
}

func (s *Server) PublishMessageReactionsUpdated(_ context.Context, userIDs []string, event messageapp.ReactionEvent) {
	if len(userIDs) == 0 {
		return
	}
	queuedConnections := s.realtime.SendToUsers(userIDs, withConversationChange(realtimeMessageReactionsUpdatedEvent(event), event.Change))
	if event.ActorAppID != "" {
		slog.Info("app reaction update queued",
			"conversation_id", event.ConversationID, "message_id", event.MessageID,
			"app_id", event.ActorAppID, "reaction_version", event.ReactionVersion,
			"recipient_users", len(userIDs), "queued_connections", queuedConnections,
		)
	}
}

func (s *Server) DeliverAppEvents(ctx context.Context, events []messageapp.AppEvent) {
	if s.appConnections == nil {
		return
	}
	heads := make(map[string]int64)
	for _, event := range events {
		heads[event.AppID] = max(heads[event.AppID], event.Cursor)
	}
	for id, cursor := range heads {
		s.deliverThrough(ctx, id, cursor)
	}
}

func legacyMessageResponse(value messageapp.Message) messageResponse {
	reactions := make([]messageReactionResponse, len(value.Reactions))
	for index, reaction := range value.Reactions {
		reactions[index] = messageReactionResponse{
			Count: reaction.Count, ReactedByMe: reaction.ReactedByMe, Text: reaction.Text,
			Users: newLegacyMessageReactionUserResponses(reaction.Users),
		}
	}
	response := messageResponse{
		ContentVersion:   max(1, value.ContentVersion),
		Summary:          value.Summary,
		ClientMessageID:  value.ClientMessageID,
		Body:             value.Body,
		ConversationID:   value.ConversationID,
		CreatedAt:        value.CreatedAt,
		EditableBody:     value.EditableBody,
		ID:               value.ID,
		ReplyToMessageID: value.ReplyToMessageID,
		ReactionVersion:  value.ReactionVersion,
		Reactions:        reactions,
		RevokedAt:        value.RevokedAt,
		RevokedByUserID:  value.RevokedByUserID,
		Sender:           messageSenderResponse{ID: value.Sender.ID, Type: value.Sender.Type},
		Seq:              value.Seq,
	}
	if value.RevokedAt != nil {
		response.Summary = ""
	}
	if value.Choice != nil {
		choice := newRealtimeMessageChoiceState(*value.Choice)
		choice.MyOptionIDs = append([]string{}, value.Choice.MyOptionIDs...)
		response.Choice = &choice
	}
	if value.DelegatedBy != nil {
		response.DelegatedBy = &messageDelegatedByResponse{
			ID: value.DelegatedBy.ID, Name: value.DelegatedBy.Name, Type: value.DelegatedBy.Type,
		}
	}
	if value.ReplyTo != nil {
		response.ReplyTo = &messageReplyToResponse{
			ID: value.ReplyTo.ID,
			Sender: messageReplyToSenderResponse{
				ID: value.ReplyTo.Sender.ID, Name: value.ReplyTo.Sender.Name, Type: value.ReplyTo.Sender.Type,
			},
			Seq: value.ReplyTo.Seq, Summary: value.ReplyTo.Summary,
		}
	}
	if value.Topic != nil {
		recentReplies := make([]messageTopicReplyResponse, len(value.Topic.RecentReplies))
		for index, reply := range value.Topic.RecentReplies {
			recentReplies[index] = messageTopicReplyResponse{
				CreatedAt: reply.CreatedAt, ID: reply.ID,
				Sender: messageSenderResponse{ID: reply.Sender.ID, Type: reply.Sender.Type}, Summary: reply.Summary,
			}
		}
		response.Topic = &messageTopicResponse{
			Archived: value.Topic.Archived, ConversationID: value.Topic.ConversationID,
			RecentReplies: recentReplies,
		}
	}
	return response
}

func newLegacyMessageReactionUserResponses(values []messageapp.ReactionUser) []messageReactionUserResponse {
	result := make([]messageReactionUserResponse, len(values))
	for index, value := range values {
		result[index] = messageReactionUserResponse{ID: value.ID, Name: value.Name, Type: value.Type}
	}
	return result
}

func legacyStoredMessage(value messageapp.Message) store.Message {
	var senderID *string
	if value.Sender.ID != "" {
		sender := value.Sender.ID
		senderID = &sender
	}
	var clientMessageID *string
	if value.ClientMessageID != "" {
		clientID := value.ClientMessageID
		clientMessageID = &clientID
	}
	return store.Message{
		ID: value.ID, ConversationID: value.ConversationID, Seq: value.Seq,
		SenderType: value.Sender.Type, SenderID: senderID, ClientMessageID: clientMessageID,
		Body: value.Body, Summary: value.Summary, CreatedAt: value.CreatedAt,
	}
}
