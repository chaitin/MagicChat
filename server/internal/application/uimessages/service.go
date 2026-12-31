// Package uimessages owns application UI message admission, durable identities,
// replay authorization and resource preparation, independently of transport.
package uimessages

import (
	"context"

	appapp "app/internal/application/app"
	fileapp "app/internal/application/file"
	messageapp "app/internal/application/message"
	"app/internal/config"
	"app/internal/store"

	"gorm.io/gorm"
)

type Error struct {
	Code              string
	Message           string
	RetryAfterSeconds int
	RejectMessage     bool
}

func (e Error) Error() string             { return e.Message }
func newError(code, message string) Error { return Error{Code: code, Message: message} }

type Resources interface {
	ValidateSource(context.Context, string) error
	Bitmap(context.Context, string, bool) ([]byte, int, int, error)
}
type Dependencies struct {
	DB        *gorm.DB
	Config    config.UIMessagesConfig
	Apps      *appapp.Service
	Messages  messageapp.AppService
	Files     fileapp.ClientService
	Resources Resources
}
type Service struct {
	db        *gorm.DB
	config    config.UIMessagesConfig
	apps      *appapp.Service
	messages  messageapp.AppService
	files     fileapp.ClientService
	resources Resources
}

func NewService(d Dependencies) *Service {
	return &Service{db: d.DB, config: d.Config, apps: d.Apps, messages: d.Messages, files: d.Files, resources: d.Resources}
}

type Result struct {
	Conversation store.Conversation
	Message      store.Message
	Created      bool
}
