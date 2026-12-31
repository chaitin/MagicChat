package message

import (
	"context"
	"errors"
	"time"

	appapp "app/internal/application/app"
	conversationapp "app/internal/application/conversation"
	"app/internal/application/conversationaccess"
	"app/internal/application/directmessagepolicy"
	"app/internal/store"

	"gorm.io/gorm"
)

func (s *Service) CreateAsApp(ctx context.Context, cmd CreateAsAppCommand) (CreateResult, error) {
	if cmd.Finalize == nil {
		return CreateResult{}, internalError(errors.New("message finalizer is required"))
	}
	replyToMessageID, err := normalizeOptionalUUID(cmd.ReplyToMessageID, "引用消息 ID")
	if err != nil {
		return CreateResult{}, InvalidRequestError(err.Error(), err)
	}
	var created bool
	var message store.Message
	memberUserIDs := []string{}
	mentionedUserIDs := []string{}
	choiceUserIDs := []string{}

	// App send IDs are reserved per app, including sends addressed by target user.
	key := linkSendKey{senderType: store.MessageSenderTypeApp, senderID: cmd.AppID, clientMessageID: cmd.ClientMessageID}
	err = s.runSendTransaction(ctx, key, sendBody{raw: cmd.Body, finalize: cmd.Finalize}, func(tx *gorm.DB, finish finishSendBody) error {
		app, err := appapp.LockUsableApp(tx, cmd.AppID)
		if err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errConversationAccessDenied
			}
			return err
		}
		if err := lockAppMessageSend(tx, cmd.AppID); err != nil {
			return err
		}
		var actor store.User
		if cmd.ActorID != "" {
			if err := tx.First(&actor, "id = ? AND status = ?", cmd.ActorID, store.UserStatusActive).Error; err != nil {
				if errors.Is(err, gorm.ErrRecordNotFound) {
					return errConversationAccessDenied
				}
				return err
			}
			if cmd.TargetUserID != "" {
				if s.directMessaging != nil {
					if err := s.directMessaging.Require(tx, cmd.ActorID, cmd.TargetUserID); err != nil {
						if errors.Is(err, directmessagepolicy.ErrRecipientUnavailable) {
							return errDirectMessageUnavailable
						}
						return err
					}
				}
			} else {
				access, err := loadUserConversationAccess(tx, cmd.ConversationID, cmd.ActorID, true)
				if err != nil {
					return err
				}
				if err := s.ensureUserConversationSendable(tx, access, cmd.ActorID, 0, time.Now().UTC()); err != nil {
					return err
				}
			}
		}
		now, err := s.appMessageSendTime(tx)
		if err != nil {
			return err
		}
		if cmd.TargetUserID != "" {
			opened, _, err := conversationapp.OpenAppInitiatedConversation(tx, app, cmd.TargetUserID, now)
			if err != nil {
				return err
			}
			cmd.ConversationID = opened.ID
		}
		access, member, participant, err := requireAppConversationAccess(tx, cmd.ConversationID, cmd.AppID, true, false)
		if err != nil {
			return err
		}
		conversation := access.Conversation
		if err := validateAppConversationSendable(tx, access, cmd.AppID); err != nil {
			return err
		}
		if err := conversationaccess.EnsureTopicParticipant(
			tx, access, store.ConversationMemberTypeApp, cmd.AppID,
			store.TopicParticipantReasonMessage, 0, 0, time.Now().UTC(),
		); err != nil {
			return err
		}
		existing, ok, err := findExistingMessageByClientMessageID(
			tx, cmd.ConversationID, store.MessageSenderTypeApp, cmd.AppID, cmd.ClientMessageID,
		)
		if err != nil {
			return err
		}
		if ok {
			message = existing
			return nil
		}
		visibleFromSeq := member.HistoryVisibleFromSeq
		if participant != nil {
			visibleFromSeq = participant.HistoryVisibleFromSeq
		}
		var recipient *string
		if directID, ok := conversationaccess.DirectAppConversationID(access); ok {
			var relation store.AppConversation
			if err := tx.First(&relation, "conversation_id = ?", directID).Error; err != nil {
				return err
			}
			var user store.User
			if err := tx.First(&user, "id = ? AND status = ?", relation.UserID, store.UserStatusActive).Error; err != nil {
				return err
			}
			recipient = &relation.UserID
			if relation.AppID == cmd.AppID {
				if err := tx.Model(&store.AppConversation{}).Where("conversation_id = ?", directID).Update("app_initiated", true).Error; err != nil {
					return err
				}
			}
		}
		if err := reserveAppMessageSend(tx, cmd.AppID, cmd.ClientMessageID, recipient, now); err != nil {
			return err
		}
		if err := validateReplyToMessage(tx, cmd.ConversationID, visibleFromSeq, replyToMessageID); err != nil {
			return err
		}
		finalBody, summary, err := finish()
		if err != nil {
			return err
		}
		now, err = s.appMessageSendTime(tx)
		if err != nil {
			return err
		}
		if err := tx.Model(&store.AppMessageSend{}).Where("app_id = ? AND client_message_id = ?", cmd.AppID, cmd.ClientMessageID).Update("created_at", now).Error; err != nil {
			return err
		}
		message = store.Message{
			SenderType: store.MessageSenderTypeApp, SenderID: &cmd.AppID, ClientMessageID: &cmd.ClientMessageID,
			ReplyToMessageID: replyToMessageID, Body: finalBody, Summary: summary, CreatedAt: now, UpdatedAt: now,
		}
		if cmd.ActorID != "" {
			kind := store.MessageSenderTypeUser
			message.DelegatedByType = &kind
			message.DelegatedByID = &cmd.ActorID
			message.DelegatedByName = actor.Name
		}
		if err := store.AppendMessagesTx(tx, &conversation, &message); err != nil {
			return err
		}
		if cmd.UIRequestLeaseID != "" {
			update := tx.Model(&store.AppUISendRequest{}).Where("app_id=? AND request_id=? AND status='running' AND lease_id=? AND lease_until>?", cmd.AppID, cmd.ClientMessageID, cmd.UIRequestLeaseID, time.Now().UTC()).Updates(map[string]any{"status": "succeeded", "conversation_id": message.ConversationID, "message_id": message.ID, "lease_id": ""})
			if update.Error != nil {
				return update.Error
			}
			if update.RowsAffected != 1 {
				return errors.New("ui send execution lease expired")
			}
		}
		mentionedUserIDs, err = updateConversationMentionedSeq(tx, access, message.Seq, finalBody, now)
		if err != nil {
			return err
		}
		memberUserIDs, err = loadConversationDeliveryUserIDs(tx, access)
		if err != nil {
			return err
		}
		choiceUserIDs, err = updateConversationChoiceSeq(tx, access, message.Seq, finalBody, memberUserIDs, now)
		if err != nil {
			return err
		}
		created = true
		return nil
	})
	if err != nil {
		return CreateResult{}, mapAppCreateError(err)
	}
	converted := newAppCreateResultMessage(message)
	if created && s.notifications != nil {
		publishContext := ctx
		if cmd.AfterCommit != nil {
			// The request may disconnect after commit. The durable message still
			// needs to reach the normal realtime and push pipeline.
			publishContext = context.WithoutCancel(ctx)
		}
		publish := func() {
			s.notifications.PublishSharedMessageCreated(publishContext, memberUserIDs, converted)
			s.notifications.PublishMembersMentioned(publishContext, mentionedUserIDs, message.ConversationID, message.Seq)
			s.notifications.PublishMembersChoiceReceived(publishContext, choiceUserIDs, message.ConversationID, message.Seq)
		}
		if cmd.AfterCommit != nil {
			cmd.AfterCommit(publish)
		} else {
			publish()
		}
	}
	return CreateResult{Created: created, Message: converted}, nil
}

func (s *Service) CreateDelegated(ctx context.Context, cmd CreateDelegatedCommand) (CreateResult, error) {
	if cmd.Finalize == nil {
		return CreateResult{}, internalError(errors.New("message finalizer is required"))
	}
	var created bool
	var message store.Message
	memberUserIDs := []string{}
	mentionedUserIDs := []string{}
	choiceUserIDs := []string{}

	key := linkSendKey{store.MessageSenderTypeUser, cmd.AccountID, cmd.ConversationID, cmd.ClientMessageID}
	err := s.runSendTransaction(ctx, key, sendBody{raw: cmd.Body, finalize: cmd.Finalize}, func(tx *gorm.DB, finish finishSendBody) error {
		// A preview may have outlived the grant checked by the request handler.
		if _, err := appapp.LockUsableApp(tx, cmd.DelegatedBy.ID); err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errConversationAccessDenied
			}
			return err
		}
		access, err := loadUserConversationAccess(tx, cmd.ConversationID, cmd.AccountID, true)
		if err != nil {
			return err
		}
		if err := authorizeRunAsTrigger(tx, RunAsTriggerCommand{
			ActorID: cmd.AccountID, ActorType: store.MessageSenderTypeUser, AppID: cmd.DelegatedBy.ID,
			TriggerMessageID: cmd.TriggerMessageID, AuthorizationConversationID: cmd.AuthorizationConversationID,
		}); err != nil {
			return err
		}
		conversation := access.Context.Conversation
		if err := s.ensureUserConversationSendable(tx, access, cmd.AccountID, 0, time.Now().UTC()); err != nil {
			return err
		}
		existing, ok, err := findExistingMessageByClientMessageID(
			tx, cmd.ConversationID, store.MessageSenderTypeUser, cmd.AccountID, cmd.ClientMessageID,
		)
		if err != nil {
			return err
		}
		if ok {
			message = existing
			return advanceUserConversationReadSeq(tx, access.Context, cmd.AccountID, existing.Seq, &existing.ID, time.Now().UTC())
		}
		finalBody, summary, err := finish()
		if err != nil {
			return err
		}
		delegatedByType := cmd.DelegatedBy.Type
		delegatedByID := cmd.DelegatedBy.ID
		now := time.Now().UTC()
		message = store.Message{
			SenderType: store.MessageSenderTypeUser, SenderID: &cmd.AccountID, ClientMessageID: &cmd.ClientMessageID,
			DelegatedByType: &delegatedByType, DelegatedByID: &delegatedByID, DelegatedByName: cmd.DelegatedBy.Name,
			Body: finalBody, Summary: summary, CreatedAt: now, UpdatedAt: now,
		}
		if err := store.AppendMessagesTx(tx, &conversation, &message); err != nil {
			return err
		}
		if err := advanceUserConversationReadSeq(tx, access.Context, cmd.AccountID, message.Seq, &message.ID, now); err != nil {
			return err
		}
		mentionedUserIDs, err = updateConversationMentionedSeq(tx, access.Context, message.Seq, finalBody, now)
		if err != nil {
			return err
		}
		memberUserIDs, err = loadConversationDeliveryUserIDs(tx, access.Context)
		if err != nil {
			return err
		}
		choiceUserIDs, err = updateConversationChoiceSeq(tx, access.Context, message.Seq, finalBody, memberUserIDs, now)
		if err != nil {
			return err
		}
		created = true
		return nil
	})
	if err != nil {
		return CreateResult{}, mapAppCreateError(err)
	}
	converted := newAppCreateResultMessage(message)
	if created && s.notifications != nil {
		s.notifications.PublishSharedMessageCreated(ctx, memberUserIDs, converted)
		s.notifications.PublishMembersMentioned(ctx, mentionedUserIDs, message.ConversationID, message.Seq)
		s.notifications.PublishMembersChoiceReceived(ctx, choiceUserIDs, message.ConversationID, message.Seq)
	}
	return CreateResult{Created: created, Message: converted}, nil
}

// App request responses historically return the stored body even when an
// idempotent retry finds a message that has since been revoked.
func newAppCreateResultMessage(message store.Message) Message {
	converted := newMessage(message)
	converted.Body = message.Body
	return converted
}

func mapAppCreateError(err error) error {
	var applicationError *Error
	if errors.As(err, &applicationError) {
		return applicationError
	}
	switch {
	case errors.Is(err, gorm.ErrRecordNotFound):
		return NotFoundError("会话不存在", err)
	case errors.Is(err, errDirectMessageUnavailable):
		return &Error{Code: CodeDirectMessageUnavailable, Message: "当前无法向该用户发送消息", Cause: err}
	case errors.Is(err, errConversationAccessDenied):
		return forbidden("无权访问会话", err)
	case errors.Is(err, errConversationNotSendable):
		return forbidden("当前会话不能发送消息", err)
	case errors.Is(err, errAppDirectAccessDenied):
		return forbidden("对方当前无权直接使用此应用", err)
	case errors.Is(err, errReplyToMessageInvalid):
		return InvalidRequestError("引用消息无效", err)
	default:
		return err
	}
}
