package message

import (
	"encoding/json"
	"net/url"
	"os"
	"strings"
	"testing"

	"app/internal/store"
	"github.com/google/uuid"
)

func TestPostgresUserNotificationsWithoutApplication(t *testing.T) {
	dsn := os.Getenv("POSTGRES_TEST_DSN")
	if dsn == "" {
		t.Skip("requires isolated PostgreSQL")
	}
	base, err := store.OpenPostgres(dsn)
	if err != nil {
		t.Fatal(err)
	}
	basePool, _ := base.DB()
	schema := "user_notice_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if err := base.Exec("CREATE SCHEMA " + schema).Error; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = base.Exec("DROP SCHEMA " + schema + " CASCADE").Error; basePool.Close() })
	parsed, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	query := parsed.Query()
	query.Set("search_path", schema)
	parsed.RawQuery = query.Encode()
	db, err := store.OpenPostgres(parsed.String())
	if err != nil {
		t.Fatal(err)
	}
	pool, _ := db.DB()
	t.Cleanup(func() { pool.Close() })
	if err := store.RunGooseMigrations(db, "postgres", "../../../migrations"); err != nil {
		t.Fatal(err)
	}
	f := insertMessageTestFixture(t, db)
	if err := db.Model(&store.Conversation{}).Where("id=?", f.conversation.ID).Update("kind", "group").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Where("conversation_id=? AND member_type='app'", f.conversation.ID).Delete(&store.ConversationMember{}).Error; err != nil {
		t.Fatal(err)
	}
	svc := NewService(Dependencies{DB: db})
	for _, self := range []bool{false, true} {
		cmd := IntegrationNotificationCommand{ClientID: "document-service", ActorID: f.user.ID, ConversationID: f.conversation.ID, ClientMessageID: uuid.NewString(), Body: json.RawMessage("{}"), Finalize: FinalizeDocumentNotification("Shared document")}
		if self {
			cmd.ConversationID = ""
			cmd.TargetUserID = f.user.ID
		}
		result, _, err := svc.CreateIntegrationNotification(t.Context(), db, cmd)
		if err != nil {
			t.Fatal(err)
		}
		if result.Message.Sender.Type != "user" || result.Message.Sender.ID != f.user.ID || result.Message.DelegatedBy != nil {
			t.Fatalf("wrong notification sender: %+v", result.Message)
		}
		var stored store.Message
		if err := db.First(&stored, "id=?", result.Message.ID).Error; err != nil {
			t.Fatal(err)
		}
		if stored.DelegatedByID != nil || stored.SenderID == nil || *stored.SenderID != f.user.ID {
			t.Fatal("source attribution leaked into message identity")
		}
		repeat, _, err := svc.CreateIntegrationNotification(t.Context(), db, cmd)
		if err != nil || repeat.Created || repeat.Message.ID != result.Message.ID {
			t.Fatal("same operation was duplicated", err)
		}
	}
}
