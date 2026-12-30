package message

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"testing"
	"time"

	"app/internal/application/directmessagepolicy"
	"app/internal/store"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

func TestIntegrationUserNotificationAuditsActorAndPublishesOnlyAfterCommit(t *testing.T) {
	db := openMessageTestDB(t)
	fixture := insertMessageTestFixture(t, db)
	if err := db.Model(&store.Conversation{}).Where("id = ?", fixture.conversation.ID).Update("kind", store.ConversationKindGroup).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Where("conversation_id=? AND member_type='app'", fixture.conversation.ID).Delete(&store.ConversationMember{}).Error; err != nil {
		t.Fatal(err)
	}
	order := []string{}
	recorder := &messageNotificationRecorder{db: db, order: &order}
	svc := NewService(Dependencies{DB: db, Notifications: recorder})
	cmd := IntegrationNotificationCommand{ClientID: "document-service", ActorID: fixture.user.ID, ConversationID: fixture.conversation.ID, ClientMessageID: "oidc-notification", Body: json.RawMessage(`{"type":"card","title":"Document","description":"文档通知","url":"https://docs.example/studio/docs/abcd"}`), Finalize: FinalizeDocumentNotification("Document")}
	var result CreateResult
	var publish func()
	if err := db.Transaction(func(tx *gorm.DB) error {
		var err error
		result, publish, err = svc.CreateIntegrationNotification(context.Background(), tx, cmd)
		if err != nil {
			return err
		}
		if len(recorder.created) != 0 {
			t.Fatal("published before outer commit")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if result.Message.Sender.Type != store.MessageSenderTypeUser || result.Message.Sender.ID != fixture.user.ID || result.Message.DelegatedBy != nil {
		t.Fatalf("wrong actor or unexpected delegation: %#v", result.Message)
	}
	if publish == nil {
		t.Fatal("missing post-commit callback")
	}
	publish()
	if len(recorder.created) != 1 {
		t.Fatalf("deliveries %d", len(recorder.created))
	}
	// Retry is handled without duplicating realtime delivery.
	if err := db.Transaction(func(tx *gorm.DB) error {
		repeated, publish, err := svc.CreateIntegrationNotification(context.Background(), tx, cmd)
		if err != nil {
			return err
		}
		if repeated.Created || repeated.Message.ID != result.Message.ID || publish != nil {
			t.Fatal("duplicate send")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	cmd.ClientMessageID = "rolled-back"
	err := db.Transaction(func(tx *gorm.DB) error {
		if _, _, err := svc.CreateIntegrationNotification(context.Background(), tx, cmd); err != nil {
			return err
		}
		return errors.New("abort outer transaction")
	})
	if err == nil {
		t.Fatal("expected rollback")
	}
	var n int64
	db.Model(&store.Message{}).Where("client_message_id = ?", cmd.ClientMessageID).Count(&n)
	if n != 0 {
		t.Fatal("message survived rollback")
	}
}
func TestIntegrationUserNotificationRequiresActiveActorMembershipAndPosting(t *testing.T) {
	db := openMessageTestDB(t)
	fixture := insertMessageTestFixture(t, db)
	db.Model(&store.Conversation{}).Where("id = ?", fixture.conversation.ID).Update("kind", store.ConversationKindGroup)
	svc := NewService(Dependencies{DB: db})
	cmd := IntegrationNotificationCommand{ClientID: "document-service", ActorID: uuid.NewString(), ConversationID: fixture.conversation.ID, ClientMessageID: "test", Body: json.RawMessage(`{"type":"card"}`), Finalize: FinalizeDocumentNotification("Document")}
	send := func() error {
		_, _, err := svc.CreateIntegrationNotification(context.Background(), db, cmd)
		return err
	}
	if err := send(); ErrorCodeOf(err) != CodeForbidden {
		t.Fatalf("unknown actor accepted: %v", err)
	}
	cmd.ActorID = fixture.user.ID
	db.Model(&store.Conversation{}).Where("id = ?", fixture.conversation.ID).Update("posting_policy", store.ConversationPostingPolicyMuted)
	if err := send(); ErrorCodeOf(err) != CodeForbidden {
		t.Fatalf("muted group accepted: %v", err)
	}
	db.Model(&store.Conversation{}).Where("id = ?", fixture.conversation.ID).Update("posting_policy", store.ConversationPostingPolicyOpen)
	db.Model(&store.ConversationMember{}).Where("conversation_id = ? AND member_id = ?", fixture.conversation.ID, fixture.user.ID).Update("left_at", time.Now())
	if err := send(); err == nil {
		t.Fatal("former member accepted")
	}
	var n int64
	db.Model(&store.Message{}).Count(&n)
	if n != 0 {
		t.Fatal("forbidden request created message")
	}
}

func TestIntegrationNotificationActorQueryOutageCanBeRetried(t *testing.T) {
	db := openMessageTestDB(t)
	f := insertMessageTestFixture(t, db)
	db.Model(&store.Conversation{}).Where("id=?", f.conversation.ID).Update("kind", store.ConversationKindGroup)
	svc := NewService(Dependencies{DB: db})
	cmd := IntegrationNotificationCommand{ClientID: "document-service", ActorID: f.user.ID, ConversationID: f.conversation.ID, ClientMessageID: "query-outage", Body: json.RawMessage(`{"type":"card","title":"Document"}`), Finalize: FinalizeDocumentNotification("Document")}
	failure := errors.New("statement timeout")
	if err := db.Callback().Query().Before("gorm:query").Register("test:actor-outage", func(tx *gorm.DB) {
		if tx.Statement.Table == "users" {
			tx.AddError(failure)
		}
	}); err != nil {
		t.Fatal(err)
	}
	_, publish, err := svc.CreateIntegrationNotification(context.Background(), db, cmd)
	db.Callback().Query().Remove("test:actor-outage")
	if !errors.Is(err, failure) || ErrorCodeOf(err) != CodeInternal || publish != nil {
		t.Fatalf("query failure became permanent: %v", err)
	}
	result, _, err := svc.CreateIntegrationNotification(context.Background(), db, cmd)
	if err != nil || !result.Created {
		t.Fatalf("same operation did not recover: %v", err)
	}
}

func TestIntegrationNotificationDirectPolicyDistinguishesOutagesFromDenials(t *testing.T) {
	for _, stage := range []string{"blocks"} {
		t.Run(stage, func(t *testing.T) {
			db := openMessageTestDB(t)
			if err := db.AutoMigrate(&store.UserBlock{}, &store.DirectConversation{}); err != nil {
				t.Fatal(err)
			}
			f := insertMessageTestFixture(t, db)
			actor := store.User{ID: uuid.NewString(), Email: "actor@example.test", Name: "Actor", Status: store.UserStatusActive}
			if err := db.Create(&actor).Error; err != nil {
				t.Fatal(err)
			}
			svc := NewService(Dependencies{DB: db, DirectMessaging: directmessagepolicy.New()})
			cmd := IntegrationNotificationCommand{ClientID: "document-service", ActorID: actor.ID, TargetUserID: f.user.ID, ClientMessageID: "policy-query-outage", Body: json.RawMessage(`{"type":"card","title":"Document"}`), Finalize: FinalizeDocumentNotification("Document")}
			failure := errors.New("temporary policy query timeout")
			if err := db.Callback().Query().Before("gorm:query").Register("test:policy-outage", func(tx *gorm.DB) {
				if tx.Statement.Table == "user_blocks" {
					tx.AddError(failure)
				}
			}); err != nil {
				t.Fatal(err)
			}
			_, publish, err := svc.CreateIntegrationNotification(context.Background(), db, cmd)
			db.Callback().Query().Remove("test:policy-outage")
			if !errors.Is(err, failure) || ErrorCodeOf(err) != CodeInternal || publish != nil {
				t.Fatalf("policy outage became a permanent denial: %v", err)
			}
			result, _, err := svc.CreateIntegrationNotification(context.Background(), db, cmd)
			if err != nil || !result.Created {
				t.Fatalf("retry after recovery: %v", err)
			}
			err = db.Create(&store.UserBlock{BlockerUserID: f.user.ID, BlockedUserID: actor.ID}).Error
			if err != nil {
				t.Fatal(err)
			}
			cmd.ClientMessageID = "explicit-policy-denial"
			_, _, err = svc.CreateIntegrationNotification(context.Background(), db, cmd)
			if ErrorCodeOf(err) != CodeDirectMessageUnavailable {
				t.Fatalf("explicit denial did not remain permanent: %v", err)
			}
		})
	}
}

func TestIntegrationNotificationUsesUserDirectConversationAndSupportsSelf(t *testing.T) {
	for _, self := range []bool{false, true} {
		t.Run(fmt.Sprint(self), func(t *testing.T) {
			db := openMessageTestDB(t)
			f := insertMessageTestFixture(t, db)
			if err := db.AutoMigrate(&store.DirectConversation{}); err != nil {
				t.Fatal(err)
			}
			actor := f.user
			if !self {
				actor = store.User{ID: uuid.NewString(), Email: "initiator@example.test", Name: "Initiator", Status: store.UserStatusActive}
				if err := db.Create(&actor).Error; err != nil {
					t.Fatal(err)
				}
			}
			svc := NewService(Dependencies{DB: db})
			cmd := IntegrationNotificationCommand{ClientID: "document-service", ActorID: actor.ID, TargetUserID: f.user.ID, ClientMessageID: "notification-direct", Body: json.RawMessage("{}"), Finalize: FinalizeDocumentNotification("Shared document")}
			result, _, err := svc.CreateIntegrationNotification(t.Context(), db, cmd)
			if err != nil {
				t.Fatal(err)
			}
			if !result.Created || result.Message.Sender.Type != "user" || result.Message.Sender.ID != actor.ID || result.Message.DelegatedBy != nil {
				t.Fatalf("wrong sender: %+v", result)
			}
			var conversation store.Conversation
			if err := db.First(&conversation, "id=?", result.Message.ConversationID).Error; err != nil {
				t.Fatal(err)
			}
			if conversation.Kind != store.ConversationKindDirect {
				t.Fatal("notification used an application conversation")
			}
			repeated, _, err := svc.CreateIntegrationNotification(t.Context(), db, cmd)
			if err != nil || repeated.Created || repeated.Message.ID != result.Message.ID {
				t.Fatal("notification retry duplicated a message", err)
			}
			var members int64
			if err := db.Model(&store.ConversationMember{}).Where("conversation_id=? AND member_type='user'", conversation.ID).Count(&members).Error; err != nil {
				t.Fatal(err)
			}
			expected := int64(2)
			if self {
				expected = 1
			}
			if members != expected {
				t.Fatalf("direct members=%d, want %d", members, expected)
			}
		})
	}
}
