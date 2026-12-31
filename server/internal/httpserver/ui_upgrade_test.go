package httpserver

import (
	"github.com/labstack/echo/v4"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestUIUpgradeKeepsMessageAvailable(t *testing.T) {
	e := echo.New()
	body := "完整消息"
	reads := 0
	e.GET("/api/client/conversations/c/messages", func(c echo.Context) error { reads++; return c.String(200, body) }, uiClientGate(true))
	old := httptest.NewRecorder()
	e.ServeHTTP(old, httptest.NewRequest(http.MethodGet, "/api/client/conversations/c/messages", nil))
	if old.Code != 426 || !strings.Contains(old.Body.String(), "client_upgrade_required") || reads != 0 {
		t.Fatal("old client did not receive upgrade response")
	}
	req := httptest.NewRequest(http.MethodGet, "/api/client/conversations/c/messages", nil)
	req.Header.Set("X-MagicChat-UI-Version", "1")
	upgraded := httptest.NewRecorder()
	e.ServeHTTP(upgraded, req)
	if upgraded.Code != 200 || upgraded.Body.String() != body || reads != 1 {
		t.Fatal("upgrade did not restore original message")
	}
}

func TestUIUpgradeDoesNotGateProjectBindings(t *testing.T) {
	for _, method := range []string{http.MethodGet, http.MethodPost, http.MethodDelete} {
		for _, path := range []string{"/api/client/conversations/c/projects", "/api/client/conversations/c/projects/p"} {
			e := echo.New()
			e.Add(method, path, func(c echo.Context) error { return c.NoContent(http.StatusNoContent) }, uiClientGate(true))
			response := httptest.NewRecorder()
			e.ServeHTTP(response, httptest.NewRequest(method, path, nil))
			if response.Code != http.StatusNoContent {
				t.Errorf("%s %s: %d", method, path, response.Code)
			}
		}
	}
}

func TestUIUpgradeDoesNotGateGroupProjectSync(t *testing.T) {
	for _, tc := range []struct {
		method, path string
		status       int
	}{
		{http.MethodGet, "/api/client/v2/sync/groups/group-id/projects", http.StatusNoContent},
		{http.MethodPost, "/api/client/v2/sync/groups/group-id/projects", http.StatusUpgradeRequired},
		{http.MethodGet, "/api/client/v2/sync/groups/group-id/projects/messages", http.StatusUpgradeRequired},
		{http.MethodGet, "/api/client/v2/sync/groups/group-id", http.StatusUpgradeRequired},
		{http.MethodGet, "/api/client/v2/sync/state", http.StatusUpgradeRequired},
		{http.MethodPost, "/api/client/v2/sync/messages", http.StatusUpgradeRequired},
	} {
		t.Run(tc.method+" "+tc.path, func(t *testing.T) {
			e := echo.New()
			e.Add(tc.method, tc.path, func(c echo.Context) error { return c.NoContent(http.StatusNoContent) }, uiClientGate(true))
			response := httptest.NewRecorder()
			e.ServeHTTP(response, httptest.NewRequest(tc.method, tc.path, nil))
			if response.Code != tc.status {
				t.Fatalf("status = %d, want %d: %s", response.Code, tc.status, response.Body.String())
			}
		})
	}
}
