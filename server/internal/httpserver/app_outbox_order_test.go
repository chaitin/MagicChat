package httpserver

import (
	"net/http/httptest"
	"testing"
	"time"

	appapp "app/internal/application/app"
	"app/internal/application/settings"
	"app/internal/store"
	"github.com/labstack/echo/v4"
)

func TestAppOutboxReorderedCallbacksAndReplay(t *testing.T) {
	s, db := newStatusTestServer(t)
	s.apps = appapp.NewService(appapp.Dependencies{DB: db})
	s.settings = settings.NewService(settings.Dependencies{DB: db})
	app := insertTestApp(t, db, store.App{Name: "Ordered", Enabled: true, Visibility: store.AppVisibilityPublic, ConnectionSecret: "ordering-test", CreatedAt: time.Now()})
	insert := func() int64 {
		t.Helper()
		row := store.AppEventOutbox{AppID: app.ID, Event: "message.created", Payload: []byte("{}"), CreatedAt: time.Now()}
		if err := db.Create(&row).Error; err != nil {
			t.Fatal(err)
		}
		return row.ID
	}
	first := insert()
	router := echo.New()
	router.GET("/api/app/ws", s.appWebSocket)
	server := httptest.NewServer(router)
	defer server.Close()
	socket := dialAppWebSocket(t, server, app.ID, app.ConnectionSecret)
	defer socket.Close()
	if frame := readRealtimeEvent(t, socket); frame.Cursor != first {
		t.Fatal(frame)
	}
	second, third := insert(), insert()
	s.deliverThrough(t.Context(), app.ID, third)
	s.deliverThrough(t.Context(), app.ID, first)
	s.deliverThrough(t.Context(), app.ID, second)
	fourth := insert()
	s.deliverThrough(t.Context(), app.ID, fourth)
	for _, want := range []int64{second, third, fourth} {
		if got := readRealtimeEvent(t, socket).Cursor; got != want {
			t.Fatalf("cursor %d, want %d", got, want)
		}
	}
}
