package httpserver

import (
	"app/internal/application/rtcintegration"
	"encoding/json"
	"os"
	"testing"
	"time"

	"app/internal/store"

	contracts "app/internal/meetingprotocol"

	"github.com/google/uuid"
)

func TestPostgresIntegratedEventStreamCommitOrder(t *testing.T) {
	if os.Getenv("POSTGRES_TEST_DSN") == "" {
		t.Skip("requires an isolated PostgreSQL database")
	}
	db, _ := jointDatabase(t, "stream")
	if err := store.RunGooseMigrations(db, "postgres", "../../migrations"); err != nil {
		t.Fatal(err)
	}
	sessionID := uuid.NewString()
	event := func(created time.Time) contracts.Event {
		payload, _ := json.Marshal(map[string]any{"session": rtcintegration.Session{ID: sessionID, Status: "open", Version: 1}})
		return contracts.Event{Contract: contracts.NotificationVersion, ID: uuid.NewString(), IntegrationID: "meet", SessionID: sessionID, Event: "rtc.session.updated", Version: 1, Payload: payload, CreatedAt: created}
	}
	first, second := event(time.Now()), event(time.Now().Add(-time.Hour))
	held := db.Begin()
	if held.Error != nil {
		t.Fatal(held.Error)
	}
	defer held.Rollback()
	receiverA := rtcintegration.EventReceiver{DB: held, IntegrationID: "meet"}
	if err := receiverA.Receive(t.Context(), first); err != nil {
		t.Fatal(err)
	}
	receiverB := rtcintegration.EventReceiver{DB: db, IntegrationID: "meet"}
	done := make(chan error, 1)
	go func() { done <- receiverB.Receive(t.Context(), second) }()
	select {
	case err := <-done:
		t.Fatalf("second writer bypassed uncommitted stream event: %v", err)
	case <-time.After(100 * time.Millisecond):
	}
	var count int64
	if err := db.Model(&store.RTCIntegrationEvent{}).Count(&count).Error; err != nil || count != 0 {
		t.Fatal("uncommitted event became visible", count, err)
	}
	if err := held.Commit().Error; err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("second writer did not resume after commit")
	}
	var rows []store.RTCIntegrationEvent
	if err := db.Order("seq").Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if len(rows) != 2 || rows[0].ID != first.ID || rows[1].ID != second.ID || rows[0].Seq >= rows[1].Seq {
		t.Fatalf("stream lost commit order: %+v", rows)
	}
}
