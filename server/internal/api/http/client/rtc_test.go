package client

import (
	settingsapp "app/internal/application/settings"
	"app/internal/config"
	"app/internal/store"
	"context"
	"encoding/json"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
	"net/http/httptest"
	"testing"

	"github.com/labstack/echo/v4"
)

func TestRTCLaunchHasNoNativeCommandOrMediaProxy(t *testing.T) {
	e := echo.New()
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&store.AppSettings{}); err != nil {
		t.Fatal(err)
	}
	service := settingsapp.NewService(settingsapp.Dependencies{DB: db, MeetingDefaults: config.MagicMeetConfig{PublicURL: "https://meet.test", Enabled: true}})
	RegisterRTCLaunch(e.Group(""), service, "https://canonical.chat.test")
	w := httptest.NewRecorder()
	e.ServeHTTP(w, httptest.NewRequest("GET", "http://lan.chat.test:20080/rtc/launch", nil))
	var v struct {
		Data struct {
			URL            string
			Enabled        bool
			IdentityOrigin string `json:"identity_origin"`
		}
	}
	if json.Unmarshal(w.Body.Bytes(), &v) != nil || v.Data.URL != "https://meet.test" || !v.Data.Enabled || v.Data.IdentityOrigin != "https://canonical.chat.test" {
		t.Fatal(w.Code, w.Body.String())
	}
	for _, address := range []string{"", "https://another.test"} {
		if _, err := service.UpdateModules(context.Background(), settingsapp.ModuleSettings{MeetingPublicURL: address}); err != nil {
			t.Fatal(err)
		}
		w := httptest.NewRecorder()
		e.ServeHTTP(w, httptest.NewRequest("GET", "/rtc/launch", nil))
		if json.Unmarshal(w.Body.Bytes(), &v) != nil || v.Data.URL != address || v.Data.Enabled != (address != "") {
			t.Fatal(w.Code, w.Body.String())
		}
		if w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("launch response is cacheable")
		}
	}
	for _, path := range []string{"/rtc/preferences", "/rtc/capabilities", "/rtc/sessions/active", "/rtc/sessions/id", "/rtc/livekit/rtc"} {
		w := httptest.NewRecorder()
		e.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if w.Code != 404 {
			t.Fatal("obsolete route exists", path, w.Code)
		}
	}
}
