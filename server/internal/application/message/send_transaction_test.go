package message

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"app/internal/store"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// Only the link send uses this processor; the competing text send is prepared.
type linkTestProcessor struct {
	fixedMessageBodyProcessor
	finalize FinalizeBody
}

func (p linkTestProcessor) Finalize(ctx context.Context, raw json.RawMessage) (json.RawMessage, string, error) {
	return p.finalize(ctx, raw)
}

func linkTestDB(t *testing.T) (*gorm.DB, messageTestFixture) {
	t.Helper()
	db := openMessageTestDB(t)
	fixture := insertMessageTestFixture(t, db)
	pool, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	// A second write cannot finish if the preview retains even one transaction.
	pool.SetMaxOpenConns(1)
	t.Cleanup(func() { pool.Close() })
	return db, fixture
}

func TestLinkPreviewDoesNotHoldSendTransaction(t *testing.T) {
	for _, mode := range []string{"user", "app", "delegated"} {
		t.Run(mode, func(t *testing.T) {
			db, f := linkTestDB(t)
			var trigger store.Message
			if mode == "delegated" {
				trigger = seedDelegationTrigger(t, db, f)
			}
			raw := json.RawMessage(`{"type":"link","url":"https://example.test/"}`)
			var service *Service
			calls := 0
			finalize := func(ctx context.Context, body json.RawMessage) (json.RawMessage, string, error) {
				calls++
				ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
				defer cancel()
				if mode == "app" {
					var reservations int64
					if err := db.WithContext(ctx).Model(&store.AppMessageSend{}).Count(&reservations).Error; err != nil {
						return nil, "", err
					}
					if reservations != 0 {
						return nil, "", fmt.Errorf("quota already committed before preview: %d", reservations)
					}
				}
				// While the link title is pending, another send must be able to commit first.
				other, err := service.CreatePrepared(ctx, CreatePreparedCommand{AccountID: f.user.ID, ConversationID: f.conversation.ID, ClientMessageID: "text", Body: json.RawMessage(`{"type":"text","content":"first"}`), Summary: "first"})
				if err != nil || !other.Created || other.Message.Seq != 1 {
					return nil, "", fmt.Errorf("competing send: seq=%d, err=%v", other.Message.Seq, err)
				}
				return body, "[链接] 标题", nil
			}
			service = NewService(Dependencies{DB: db, Bodies: linkTestProcessor{finalize: finalize}})
			send := func() (CreateResult, error) {
				switch mode {
				case "app":
					return service.CreateAsApp(t.Context(), CreateAsAppCommand{AppID: f.app.ID, TargetUserID: f.user.ID, Body: raw, ClientMessageID: "link", Finalize: finalize})
				case "delegated":
					return service.CreateDelegated(t.Context(), CreateDelegatedCommand{AccountID: f.user.ID, ConversationID: f.conversation.ID, Body: raw, ClientMessageID: "link", DelegatedBy: Identity{ID: f.app.ID, Type: "app"}, TriggerMessageID: trigger.ID, Finalize: finalize})
				default:
					return service.Create(t.Context(), CreateCommand{AccountID: f.user.ID, ConversationID: f.conversation.ID, ClientMessageID: "link", Body: raw})
				}
			}
			link, err := send()
			if err != nil || !link.Created || link.Message.Seq != 2 || link.Message.Summary != "[链接] 标题" {
				t.Fatalf("link send: %+v, %v", link, err)
			}
			duplicate, err := send()
			if err != nil || duplicate.Created || duplicate.Message.ID != link.Message.ID || calls != 1 {
				t.Fatalf("retry: %+v, err=%v, fetches=%d", duplicate, err, calls)
			}
		})
	}
}

func TestLinkPreviewRechecksMembershipBeforeInsert(t *testing.T) {
	db, f := linkTestDB(t)
	finalized := false
	service := NewService(Dependencies{DB: db, Bodies: linkTestProcessor{finalize: func(ctx context.Context, raw json.RawMessage) (json.RawMessage, string, error) {
		finalized = true
		ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
		err := db.WithContext(ctx).Model(&store.ConversationMember{}).Where("conversation_id = ? AND member_id = ?", f.conversation.ID, f.user.ID).Update("left_at", time.Now().UTC()).Error
		return raw, "[链接] 标题", err
	}}})
	_, err := service.Create(t.Context(), CreateCommand{AccountID: f.user.ID, ConversationID: f.conversation.ID, ClientMessageID: "link", Body: json.RawMessage(`{"type":"link","url":"https://example.test/"}`)})
	if !finalized || ErrorCodeOf(err) != CodeForbidden {
		t.Fatalf("preview=%v, err=%v", finalized, err)
	}
	var count int64
	if err := db.Model(&store.Message{}).Count(&count).Error; err != nil || count != 0 {
		t.Fatalf("messages=%d, err=%v", count, err)
	}
}

// Another request can commit the same key between the preview and the write.
func TestLinkPreviewRacingRetryKeepsCommittedMessage(t *testing.T) {
	db, f := linkTestDB(t)
	var service *Service
	var winner CreateResult
	const key = "same-client-id"
	service = NewService(Dependencies{DB: db, Bodies: linkTestProcessor{finalize: func(ctx context.Context, raw json.RawMessage) (json.RawMessage, string, error) {
		ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
		var err error
		winner, err = service.CreatePrepared(ctx, CreatePreparedCommand{AccountID: f.user.ID, ConversationID: f.conversation.ID, ClientMessageID: key, Body: raw, Summary: "first title"})
		return raw, "later title", err
	}}})
	result, err := service.Create(t.Context(), CreateCommand{AccountID: f.user.ID, ConversationID: f.conversation.ID, ClientMessageID: key, Body: json.RawMessage(`{"type":"link","url":"https://example.test/"}`)})
	if err != nil || !winner.Created || result.Created || result.Message.ID != winner.Message.ID || result.Message.Summary != "first title" {
		t.Fatalf("winner=%+v retry=%+v err=%v", winner, result, err)
	}
}

// The triggering message is in a group separate from the original fixture.
func seedDelegationTrigger(t *testing.T, db *gorm.DB, f messageTestFixture) store.Message {
	t.Helper()
	group := store.Conversation{ID: uuid.NewString(), Kind: store.ConversationKindGroup, Name: "授权群", Status: store.ConversationStatusActive, PostingPolicy: store.ConversationPostingPolicyOpen, Visibility: store.ConversationVisibilityPrivate, CreatedByUserID: f.user.ID}
	if err := db.Create(&group).Error; err != nil {
		t.Fatal(err)
	}
	members := []store.ConversationMember{{ConversationID: group.ID, MemberType: store.ConversationMemberTypeUser, MemberID: f.user.ID}, {ConversationID: group.ID, MemberType: store.ConversationMemberTypeApp, MemberID: f.app.ID}}
	if err := db.Create(&members).Error; err != nil {
		t.Fatal(err)
	}
	msg := store.Message{ID: uuid.NewString(), ConversationID: group.ID, Seq: 1, SenderType: store.MessageSenderTypeUser, SenderID: &f.user.ID, Body: json.RawMessage(`{"type":"text","content":"trigger"}`)}
	if err := db.Create(&msg).Error; err != nil {
		t.Fatal(err)
	}
	return msg
}

func TestDelegatedLinkRechecksGrantAfterPreview(t *testing.T) {
	for _, change := range []string{"disable-app", "leave-source"} {
		t.Run(change, func(t *testing.T) {
			db, f := linkTestDB(t)
			trigger := seedDelegationTrigger(t, db, f)
			target := f.conversation.ID
			if change == "disable-app" {
				target = trigger.ConversationID
			} // A group remains sendable by the user even if the app is disabled.
			previewed := false
			s := NewService(Dependencies{DB: db})
			_, err := s.CreateDelegated(t.Context(), CreateDelegatedCommand{AccountID: f.user.ID, ConversationID: target, ClientMessageID: "withdrawn-grant", DelegatedBy: Identity{ID: f.app.ID, Type: "app"}, Body: json.RawMessage(`{"type":"link","url":"https://example.test"}`), TriggerMessageID: trigger.ID, AuthorizationConversationID: trigger.ConversationID,
				Finalize: func(ctx context.Context, raw json.RawMessage) (json.RawMessage, string, error) {
					previewed = true
					var err error
					if change == "disable-app" {
						err = db.Model(&store.App{}).Where("id = ?", f.app.ID).Update("enabled", false).Error
					} else {
						err = db.Model(&store.ConversationMember{}).Where("conversation_id = ? AND member_id = ?", trigger.ConversationID, f.app.ID).Update("left_at", time.Now().UTC()).Error
					}
					return raw, "title", err
				}})
			if !previewed || ErrorCodeOf(err) != CodeForbidden {
				t.Fatalf("previewed=%v err=%v", previewed, err)
			}
			var n int64
			if err := db.Model(&store.Message{}).Where("client_message_id = ?", "withdrawn-grant").Count(&n).Error; err != nil || n != 0 {
				t.Fatalf("stored=%d err=%v", n, err)
			}
		})
	}
}

// Signals when a request actually starts waiting, without sleeping or making
// the test depend on goroutine scheduling.
type observedWait struct {
	context.Context
	once    sync.Once
	waiting chan struct{}
}

func (c *observedWait) Done() <-chan struct{} {
	c.once.Do(func() { close(c.waiting) })
	return c.Context.Done()
}

func TestConcurrentLinkRetriesFetchTitleOnce(t *testing.T) {
	db, f := linkTestDB(t)
	ctx, stop := context.WithTimeout(t.Context(), 5*time.Second)
	defer stop()
	started, release := make(chan struct{}), make(chan struct{})
	var fetches atomic.Int32
	s := NewService(Dependencies{DB: db, Bodies: linkTestProcessor{finalize: func(ctx context.Context, raw json.RawMessage) (json.RawMessage, string, error) {
		if fetches.Add(1) == 1 {
			close(started)
		}
		select {
		case <-release:
			return raw, "title", nil
		case <-ctx.Done():
			return nil, "", ctx.Err()
		}
	}}})
	cmd := CreateCommand{AccountID: f.user.ID, ConversationID: f.conversation.ID, ClientMessageID: "same-link", Body: json.RawMessage(`{"type":"link","url":"https://example.test/"}`)}
	type outcome struct {
		result CreateResult
		err    error
	}
	send := func(ctx context.Context) <-chan outcome {
		ch := make(chan outcome, 1)
		go func() { r, e := s.Create(ctx, cmd); ch <- outcome{r, e} }()
		return ch
	}
	first := send(ctx)
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	// This retry abandons the wait without cancelling the in-flight send.
	cancelCtx, cancel := context.WithCancel(ctx)
	w := &observedWait{Context: cancelCtx, waiting: make(chan struct{})}
	abandoned := send(w)
	select {
	case <-w.waiting:
	case <-ctx.Done():
		cancel()
		t.Fatal(ctx.Err())
	}
	cancel()
	if x := <-abandoned; x.err == nil {
		t.Fatal("cancelled retry succeeded")
	}
	w = &observedWait{Context: ctx, waiting: make(chan struct{})}
	second := send(w)
	select {
	case <-w.waiting:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	close(release)
	a, b := <-first, <-second
	if a.err != nil || b.err != nil || !a.result.Created || b.result.Created || a.result.Message.ID != b.result.Message.ID || fetches.Load() != 1 {
		t.Fatalf("first=%+v retry=%+v previews=%d", a, b, fetches.Load())
	}
}
