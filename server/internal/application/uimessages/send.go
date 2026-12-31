package uimessages

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	appapp "app/internal/application/app"
	messageapp "app/internal/application/message"
	"app/internal/appregistry"
	"app/internal/store"
	"app/internal/uimessage"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type SendCommand struct {
	AppID, RequestID, Fingerprint                        string
	TargetType, ConversationID, UserID, ReplyToMessageID string
	Body                                                 json.RawMessage
}

func (s *Service) reserve(ctx context.Context, cmd SendCommand) (store.AppUISendRequest, error) {
	record := store.AppUISendRequest{AppID: cmd.AppID, RequestID: cmd.RequestID, Fingerprint: cmd.Fingerprint, Status: "idle", LeaseUntil: time.Now().UTC()}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&record).Error; err != nil {
			return err
		}
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&record, "app_id=? AND request_id=?", cmd.AppID, cmd.RequestID).Error; err != nil {
			return err
		}
		if record.Fingerprint != cmd.Fingerprint {
			return newError("request_id_conflict", "请求 ID 已被不同请求使用")
		}
		if record.Status == "succeeded" {
			return nil
		}
		now := time.Now().UTC()
		if record.Status == "running" && record.LeaseUntil.After(now) {
			return limited(1)
		}
		record.Status, record.LeaseID, record.LeaseUntil = "running", uuid.NewString(), now.Add(45*time.Second)
		return tx.Save(&record).Error
	})
	return record, err
}

func (s *Service) Lookup(ctx context.Context, appID, requestID string) (store.AppUISendRequest, error) {
	var record store.AppUISendRequest
	err := s.db.WithContext(ctx).First(&record, "app_id=? AND request_id=?", appID, requestID).Error
	return record, err
}

func (s *Service) CheckFingerprint(ctx context.Context, appID, requestID, fingerprint string) error {
	if s.db == nil {
		return nil
	}
	var record store.AppUISendRequest
	query := s.db.WithContext(ctx).Where("app_id=? AND request_id=?", appID, requestID).Limit(1).Find(&record)
	if query.Error != nil {
		return query.Error
	}
	if query.RowsAffected > 0 && record.Fingerprint != fingerprint {
		return newError("request_id_conflict", "请求 ID 已被不同请求使用")
	}
	return nil
}

func (s *Service) release(ctx context.Context, record store.AppUISendRequest) {
	_ = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var current store.AppUISendRequest
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&current, "app_id=? AND request_id=?", record.AppID, record.RequestID).Error; err != nil {
			return err
		}
		if current.Status == "running" && current.LeaseID == record.LeaseID {
			return tx.Model(&current).Updates(map[string]any{"status": "idle", "lease_id": ""}).Error
		}
		return nil
	})
}

// Replay rechecks live authority. A durable identity is never a cached capability.
func (s *Service) Replay(ctx context.Context, appID string, record store.AppUISendRequest) (Result, error) {
	app, err := s.apps.GetForConnection(ctx, appID)
	if appapp.ErrorCodeOf(err) == appapp.CodeNotFound || (err == nil && !app.Enabled) {
		return Result{}, newError("forbidden", "应用不可用")
	}
	if err != nil {
		return Result{}, err
	}
	access, err := s.messages.AuthorizeAppConversation(ctx, messageapp.AppConversationAccessCommand{AppID: appID, ConversationID: record.ConversationID})
	if err != nil {
		return Result{}, err
	}
	db := s.db.WithContext(ctx)
	now := time.Now().UTC()
	var message store.Message
	if store.MessagePartitioningEnabled(db) {
		var registry store.MessageRegistry
		err = db.Where("id=? AND conversation_id=? AND revoked_at IS NULL AND deleted_at IS NULL AND partition_year>=? AND partition_year<=?", record.MessageID, record.ConversationID, store.MessageMinimumOnlineYear(now), store.MessageMaximumOnlineYear(now)).First(&registry).Error
		if err == nil {
			message, err = store.LoadMessageByRegistry(ctx, db, registry)
		}
	} else {
		err = db.Where("id=? AND conversation_id=? AND revoked_at IS NULL AND deleted_at IS NULL AND created_at>=? AND created_at<?", record.MessageID, record.ConversationID, store.MessageOnlineCutoff(now), store.MessageOnlineEnd(now)).First(&message).Error
	}
	if errors.Is(err, gorm.ErrRecordNotFound) || (err == nil && (message.Seq < access.HistoryVisibleFromSeq || message.RevokedAt != nil || message.DeletedAt != nil)) {
		return Result{}, newError("not_found", "原消息不可用")
	}
	if err != nil {
		return Result{}, err
	}
	var conversation store.Conversation
	if err := db.First(&conversation, "id=?", record.ConversationID).Error; err != nil {
		return Result{}, err
	}
	return Result{Conversation: conversation, Message: message}, nil
}

func (s *Service) resolveTarget(ctx context.Context, cmd SendCommand) (string, error) {
	db := s.db.WithContext(ctx)
	if cmd.TargetType == "user" {
		var user store.User
		err := db.First(&user, "id=? AND status=?", cmd.UserID, store.UserStatusActive).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return "", newError("not_found", "用户不存在")
		}
		// The message transaction creates/resolves the app conversation atomically.
		return "", err
	}
	var conversation store.Conversation
	if err := db.First(&conversation, "id=?", cmd.ConversationID).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return "", newError("not_found", "会话不存在")
		}
		return "", err
	}
	switch cmd.TargetType {
	case "group", "app", "topic":
		if conversation.Kind != cmd.TargetType {
			return "", newError("invalid_request", "会话类型不匹配")
		}
	case "conversation":
		if conversation.Kind == store.ConversationKindDirect && !appregistry.IsAIAssistantAppID(cmd.AppID) {
			return "", newError("forbidden", "应用不能向用户私聊发送消息")
		}
	default:
		return "", newError("invalid_request", "消息目标类型不支持")
	}
	if err := s.messages.AuthorizeAppConversationSend(ctx, messageapp.AppConversationAccessCommand{AppID: cmd.AppID, ConversationID: conversation.ID}); err != nil {
		return "", err
	}
	return conversation.ID, nil
}

func (s *Service) Send(ctx context.Context, cmd SendCommand) (Result, error) {
	if !s.config.Enabled {
		return Result{}, newError("forbidden", "应用组合消息尚未开放")
	}
	body, err := uimessage.ParseSend(cmd.Body)
	if err != nil {
		return Result{}, newError("invalid_request", err.Error())
	}
	record, err := s.reserve(ctx, cmd)
	if err != nil {
		return Result{}, err
	}
	if record.Status == "succeeded" {
		return s.Replay(ctx, cmd.AppID, record)
	}
	defer func() {
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
		defer cancel()
		s.release(cleanup, record)
	}()
	conversationID, err := s.resolveTarget(ctx, cmd)
	if err != nil {
		return Result{}, err
	}
	raw, _ := json.Marshal(body)
	created, err := s.messages.CreateAsApp(ctx, messageapp.CreateAsAppCommand{
		AppID: cmd.AppID, Body: raw, ClientMessageID: cmd.RequestID, ConversationID: conversationID, TargetUserID: cmd.UserID, ReplyToMessageID: cmd.ReplyToMessageID, UIRequestLeaseID: record.LeaseID,
		Finalize: func(ctx context.Context, _ json.RawMessage) (json.RawMessage, string, error) {
			stored, err := s.PrepareResources(ctx, cmd.AppID, body)
			if err != nil {
				return nil, "", err
			}
			encoded, err := stored.MarshalStored()
			if err != nil {
				return nil, "", newError("invalid_request", err.Error())
			}
			summary, err := stored.Summary()
			return encoded, summary, err
		},
	})
	if err != nil {
		if current, lookupErr := s.Lookup(ctx, cmd.AppID, cmd.RequestID); lookupErr == nil && current.Status == "succeeded" {
			return s.Replay(ctx, cmd.AppID, current)
		}
		return Result{}, err
	}
	result, err := s.Replay(ctx, cmd.AppID, store.AppUISendRequest{ConversationID: created.Message.ConversationID, MessageID: created.Message.ID})
	result.Created = created.Created
	return result, err
}
