package httpserver

import (
	"encoding/json"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	appapp "app/internal/application/app"
	"app/internal/application/clientsync"
	messageapp "app/internal/application/message"
	searchapp "app/internal/application/search"
	"app/internal/config"
	searchinfra "app/internal/infrastructure/search"
	"app/internal/realtime"
	"app/internal/store"
	"github.com/google/uuid"
)

func TestPostgresUIMessageSearchPrivateVersionAndRetention(t *testing.T) {
	dsn := os.Getenv("POSTGRES_TEST_DSN")
	if dsn == "" {
		t.Skip("POSTGRES_TEST_DSN is not configured")
	}
	base, err := store.OpenPostgres(dsn)
	if err != nil {
		t.Fatal(err)
	}
	schema := "ui_message_test_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if err = base.Exec(`CREATE SCHEMA "` + schema + `"`).Error; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = base.Exec(`DROP SCHEMA "` + schema + `" CASCADE`).Error })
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
	if err = store.RunPostgresMigrations(db, "../../migrations"); err != nil {
		t.Fatal(err)
	}
	cfg := config.Config{UIMessages: config.DefaultUIMessagesConfig()}
	cfg.UIMessages.Enabled = true
	if err = requireUISchema(db, cfg.UIMessages); err != nil {
		t.Fatal(err)
	}
	user := insertTestUser(t, db, "ui-postgres@example.com", "Recipient", store.UserStatusActive, time.Now())
	app := insertTestApp(t, db, store.App{ID: uuid.NewString(), Name: "UI app", Enabled: true, Visibility: store.AppVisibilityPublic})
	s := &Server{db: db, cfg: cfg, apps: appapp.NewService(appapp.Dependencies{DB: db}), messages: messageapp.NewService(messageapp.Dependencies{DB: db})}
	raw, _ := json.Marshal(map[string]any{"target": map[string]any{"type": "user", "user_id": user.ID}, "message": map[string]any{"type": "ui", "blocks": []any{map[string]any{"type": "text", "text": strings.Repeat("前", 600) + "完整内容尾部关键词"}, map[string]any{"type": "choice", "title": "选择", "selection": "single", "options": []any{map[string]string{"id": "a", "label": "今天"}, map[string]string{"id": "b", "label": "明天"}}}}}})
	request := realtime.Envelope{ID: uuid.NewString(), Method: "message.send", Payload: raw}
	sent := s.handleAppRequest(app.ID, request)
	if sent.Error != nil {
		t.Fatalf("send %+v", sent.Error)
	}
	var response appSendMessageResponse
	if err = json.Unmarshal(sent.Payload, &response); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(response.Message.Summary, "尾部关键词") {
		t.Fatal("summary was not capped")
	}
	for _, sender := range []string{"", app.ID} {
		hits, err := searchinfra.NewPostgresMessageBackend(db).SearchCandidates(t.Context(), searchapp.CandidateQuery{AccountID: user.ID, SenderID: sender, Keyword: "尾部关键词", From: time.Now().Add(-time.Hour), To: time.Now().Add(time.Hour), Limit: 10})
		if err != nil || len(hits.Candidates) != 1 || hits.Candidates[0].ID != response.Message.ID {
			t.Fatalf("full-content search %+v %v", hits, err)
		}
	}
	result, err := s.messages.SubmitChoiceResponse(t.Context(), messageapp.SubmitChoiceResponseCommand{AccountID: user.ID, ConversationID: response.Conversation.ID, MessageID: response.Message.ID, OptionIDs: []string{"a"}})
	if err != nil || result.MyChoiceVersion == nil || *result.MyChoiceVersion != 1 {
		t.Fatalf("private vote %+v %v", result, err)
	}
	state, err := (&clientsync.Service{DB: db}).StatePage(t.Context(), user.ID, clientsync.Filter{IDs: []string{response.Conversation.ID}}, false)
	if err != nil || len(state.Rows) != 1 || state.Rows[0].MyChoiceVersion != 1 || state.Rows[0].LastEventSeq != 0 {
		t.Fatalf("private state %+v %v", state, err)
	}
	snapshot, err := s.messages.ListChoiceSnapshots(t.Context(), messageapp.ListChoiceSnapshotsCommand{AccountID: user.ID, ConversationID: response.Conversation.ID, MessageIDs: []string{response.Message.ID}})
	if err != nil || snapshot.MyChoiceVersion != 1 || len(snapshot.Snapshots[0].Choice.MyOptionIDs) != 1 {
		t.Fatalf("snapshot %+v %v", snapshot, err)
	}
	if err = db.Model(&store.Message{}).Where("id=? AND conversation_id=?", response.Message.ID, response.Conversation.ID).Update("revoked_at", time.Now()).Error; err != nil {
		t.Fatal(err)
	}
	var count int64
	db.Model(&store.MessageUISearch{}).Where("message_id=?", response.Message.ID).Count(&count)
	if count != 0 {
		t.Fatal("revoked UI search text retained")
	}
	var version store.MessageUIChoiceVersion
	if err = db.Where("conversation_id=? AND user_id=?", response.Conversation.ID, user.ID).First(&version).Error; err != nil || version.Version != 1 {
		t.Fatal("revocation reset private version")
	}
	if replay := s.handleAppRequest(app.ID, request); replay.Error == nil {
		t.Fatal("revoked success replayed")
	}
}
