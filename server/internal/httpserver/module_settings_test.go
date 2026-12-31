package httpserver

import (
	"app/internal/store"
	"net/http"
	"testing"
	"time"
)

func TestAdminMeetingModuleControlsAuthenticatedLaunchWithoutRestart(t *testing.T) {
	server, db := newTestRouter(t)
	defer server.Close()
	admin := loginAsAdmin(t, server)
	user := insertTestUser(t, db, "meeting-module@test.invalid", "Meeting user", store.UserStatusActive, time.Now())
	cookie := loginAsUser(t, server, user.Email)
	for _, address := range []string{"", "https://meet.example/", "http://10.10.4.141:8090/", ""} {
		response, body := putJSON(t, server, "/api/admin/settings/modules", map[string]any{
			"document_service_url": "https://docs.example", "meeting_public_url": address,
		}, admin)
		if response.StatusCode != http.StatusOK {
			t.Fatalf("save: %d %+v", response.StatusCode, body)
		}
		settings := requireSuccess(t, body)
		response, body = getJSON(t, server, "/api/client/rtc/launch", cookie)
		if response.StatusCode != http.StatusOK {
			t.Fatalf("launch: %d %+v", response.StatusCode, body)
		}
		launch := requireSuccess(t, body)
		if launch["enabled"] != (address != "") || launch["url"] != settings["meeting_public_url"] {
			t.Fatalf("launch does not reflect admin settings: %+v %+v", launch, settings)
		}
		if response.Header.Get("Cache-Control") != "no-store" {
			t.Fatal("launch configuration can be cached")
		}
	}
	response, _ := putJSON(t, server, "/api/admin/settings/modules", map[string]any{"meeting_public_url": "https://unauthorized.example"}, cookie)
	if response.StatusCode != http.StatusUnauthorized {
		t.Fatalf("user can update admin modules: %d", response.StatusCode)
	}
}
