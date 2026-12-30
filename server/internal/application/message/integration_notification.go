package message

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	conversationapp "app/internal/application/conversation"
	"app/internal/application/directmessagepolicy"
	"app/internal/store"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

type IntegrationNotificationCommand struct {
	ClientID, ActorID, ConversationID, TargetUserID, ClientMessageID string
	MessageID                                                        string
	Body                                                             json.RawMessage
	Finalize                                                         FinalizeBody
	// Only the trusted meeting event receiver sets this resource binding.
	MeetingSessionID string
}

// A service notification is authored by its verified user. OIDC operation
// receipts audit the client and actor; no chat application is involved.
// The caller owns the outer transaction and invokes publish only after commit.
func (s *Service) CreateIntegrationNotification(ctx context.Context, db *gorm.DB, cmd IntegrationNotificationCommand) (CreateResult, func(), error) {
	if strings.TrimSpace(cmd.ClientID) == "" || len(cmd.ClientID) > 120 {
		return CreateResult{}, nil, InvalidRequestError("通知来源无效", nil)
	}
	if cmd.Finalize == nil {
		if s.bodies == nil {
			return CreateResult{}, nil, internalError(errors.New("message body processor is required"))
		}
		cmd.Finalize = s.bodies.Finalize
	}
	if _, err := normalizeClientMessageID(cmd.ClientMessageID); err != nil {
		return CreateResult{}, nil, InvalidRequestError(err.Error(), err)
	}
	var message store.Message
	var created bool
	var change store.ConversationEvent
	members, mentioned, choices := []string{}, []string{}, []string{}
	var actor store.User
	err := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.First(&actor, "id=? AND status=?", cmd.ActorID, store.UserStatusActive).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errConversationAccessDenied
			}
			return err
		}
		if cmd.TargetUserID != "" {
			var target store.User
			if err := tx.First(&target, "id=? AND status=?", cmd.TargetUserID, store.UserStatusActive).Error; err != nil {
				if errors.Is(err, gorm.ErrRecordNotFound) {
					return errConversationAccessDenied
				}
				return err
			}
			if target.ID != actor.ID && s.directMessaging != nil {
				if err := s.directMessaging.Require(tx, actor.ID, target.ID); err != nil {
					if errors.Is(err, directmessagepolicy.ErrFriendshipRequired) || errors.Is(err, directmessagepolicy.ErrRecipientUnavailable) {
						return errDirectMessageUnavailable
					}
					return err
				}
			}
			conversations := conversationapp.NewService(conversationapp.Dependencies{DB: tx, DirectMessaging: s.directMessaging})
			opened, _, err := conversations.OpenDirectForUsers(ctx, conversationapp.Identity{ID: actor.ID}, conversationapp.Identity{ID: target.ID})
			if err != nil {
				return err
			}
			cmd.ConversationID = opened.ID
		}
		access, err := loadUserConversationAccess(tx, cmd.ConversationID, actor.ID, true)
		if err != nil {
			return err
		}
		now := time.Now().UTC()
		if err := s.ensureUserConversationSendable(tx, access, actor.ID, 0, now); err != nil {
			return err
		}
		var existing store.Message
		var found bool
		if cmd.MeetingSessionID != "" {
			// The original author remains attached to the card even when a later
			// invitation to this conversation was sent by another member.
			existing, found, err = findMeetingCard(ctx, tx, cmd)
		} else {
			existing, found, err = findExistingMessageByClientMessageID(tx, cmd.ConversationID, store.MessageSenderTypeUser, actor.ID, cmd.ClientMessageID)
		}
		if err != nil {
			return err
		}
		if found {
			message = existing
			if cmd.MeetingSessionID != "" {
				message, change, err = s.updateMeetingCard(ctx, tx, cmd, existing)
				return err
			}
			return nil
		}
		body, summary, err := cmd.Finalize(ctx, cmd.Body)
		if err != nil {
			return err
		}
		id := cmd.MessageID
		if id == "" {
			id = uuid.NewString()
		} else if _, err := uuid.Parse(id); err != nil {
			return InvalidRequestError("消息标识无效", err)
		}
		message = store.Message{ID: id, ConversationID: cmd.ConversationID, Seq: access.Context.Conversation.LastMessageSeq + 1, SenderType: store.MessageSenderTypeUser, SenderID: &cmd.ActorID, ClientMessageID: &cmd.ClientMessageID, Body: body, Summary: summary, CreatedAt: now, UpdatedAt: now}
		if err := tx.Create(&message).Error; err != nil {
			return err
		}
		if err := tx.Model(&store.Conversation{}).Where("id=?", cmd.ConversationID).Updates(map[string]any{"last_message_at": now, "last_message_id": message.ID, "last_message_seq": message.Seq, "last_message_summary": summary, "updated_at": now}).Error; err != nil {
			return err
		}
		mentioned, err = updateConversationMentionedSeq(tx, access.Context, message.Seq, body, now)
		if err != nil {
			return err
		}
		members, err = loadConversationDeliveryUserIDs(tx, access.Context)
		if err != nil {
			return err
		}
		choices, err = updateConversationChoiceSeq(tx, access.Context, message.Seq, body, members, now)
		if err != nil {
			return err
		}
		created = true
		return nil
	})
	if err != nil {
		return CreateResult{}, nil, mapAppCreateError(err)
	}
	converted := newAppCreateResultMessage(message)
	if converted.Sender.ID == actor.ID {
		converted.Sender.Name = actor.Name
		if actor.Nickname != "" {
			converted.Sender.Name = actor.Nickname
		}
	}
	var publish func()
	if created && s.notifications != nil {
		publish = func() {
			published := context.WithoutCancel(ctx)
			s.notifications.PublishSharedMessageCreated(published, members, converted)
			s.notifications.PublishMembersMentioned(published, mentioned, message.ConversationID, message.Seq)
			s.notifications.PublishMembersChoiceReceived(published, choices, message.ConversationID, message.Seq)
		}
	}
	return CreateResult{Created: created, Message: converted, Change: change}, publish, nil
}

func FinalizeDocumentNotification(title string) FinalizeBody {
	return func(_ context.Context, body json.RawMessage) (json.RawMessage, string, error) {
		return body, "[文档] " + title, nil
	}
}
