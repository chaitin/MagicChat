package conversation

import (
	"strings"
	"time"

	directmessagepolicy "app/internal/application/directmessagepolicy"
	fileapp "app/internal/application/file"
	"app/internal/config"
	"app/internal/store"

	"gorm.io/gorm"
)

type Dependencies struct {
	AppEvents       AppEventPort
	DB              *gorm.DB
	Apps            config.AppsConfig
	Files           fileapp.PublicUploader
	Projects        ProjectReader
	Notifications   NotificationPort
	DirectMessaging *directmessagepolicy.Policy
	NicknamePolicy  UserNicknamePolicy
	Now             func() time.Time
}

type Service struct {
	appEvents       AppEventPort
	db              *gorm.DB
	apps            config.AppsConfig
	files           fileapp.PublicUploader
	projects        ProjectReader
	notifications   NotificationPort
	directMessaging *directmessagepolicy.Policy
	nicknamePolicy  UserNicknamePolicy
	now             func() time.Time
}

func NewService(deps Dependencies) *Service {
	now := deps.Now
	if now == nil {
		now = func() time.Time { return time.Now().UTC() }
	}
	return &Service{
		appEvents: deps.AppEvents,
		db:        deps.DB, apps: deps.Apps, files: deps.Files, projects: deps.Projects,
		notifications: deps.Notifications, directMessaging: deps.DirectMessaging, nicknamePolicy: deps.NicknamePolicy, now: now,
	}
}

func actorUser(actor Actor) store.User {
	var phone *string
	if actor.Phone != "" {
		value := actor.Phone
		phone = &value
	}
	return store.User{
		ID: strings.TrimSpace(actor.ID), Email: actor.Email, Name: actor.Name,
		Nickname: actor.Nickname, Phone: phone, Avatar: actor.Avatar,
	}
}

func newReference(conversation store.Conversation) Reference {
	return Reference{ID: conversation.ID, Name: conversation.Name, Type: conversation.Kind}
}

func newMessage(message store.Message) Message {
	senderID := ""
	if message.SenderID != nil {
		senderID = *message.SenderID
	}
	clientMessageID := ""
	if message.ClientMessageID != nil {
		clientMessageID = *message.ClientMessageID
	}
	replyToMessageID := ""
	if message.ReplyToMessageID != nil {
		replyToMessageID = *message.ReplyToMessageID
	}
	revokedByUserID := ""
	if message.RevokedByUserID != nil {
		revokedByUserID = *message.RevokedByUserID
	}
	var delegatedBy *MessageIdentity
	if message.DelegatedByType != nil && message.DelegatedByID != nil {
		delegatedBy = &MessageIdentity{ID: *message.DelegatedByID, Name: message.DelegatedByName, Type: *message.DelegatedByType}
	}
	return Message{
		ContentVersion:  max(1, message.ContentVersion),
		ClientMessageID: clientMessageID, Body: message.Body, ConversationID: message.ConversationID,
		CreatedAt: message.CreatedAt, DelegatedBy: delegatedBy, ID: message.ID,
		ReplyToMessageID: replyToMessageID, RevokedAt: message.RevokedAt,
		RevokedByUserID: revokedByUserID, Sender: MessageIdentity{ID: senderID, Type: message.SenderType},
		Seq: message.Seq, Summary: message.Summary,
	}
}

func newOptionalMessage(message *store.Message) *Message {
	if message == nil {
		return nil
	}
	converted := newMessage(*message)
	return &converted
}

var _ ClientService = (*Service)(nil)
var _ AppService = (*Service)(nil)
