package httpserver

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"app/internal/config"
	"app/internal/realtime"
	"app/internal/store"
)

func TestHTTPDocumentLinkResolvesProviderWithoutChatAuthorization(t *testing.T) {
	created := 0
	remoteID := strings.Repeat("a", 32)
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
			t.Error("app credential reached provider")
		}
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/studio/api/markdown/" && r.Method == "GET" {
			w.Write([]byte("[]"))
			return
		}
		if r.URL.Path == "/studio/api/markdown/" && r.Method == "POST" {
			created++
			json.NewEncoder(w).Encode(map[string]string{"id": remoteID})
			return
		}
		w.WriteHeader(404)
	}))
	defer provider.Close()
	server, db := newTestRouterWithDocumentConfig(t, realtime.Options{}, config.MagicDocConfig{Enabled: true, ExternalURL: provider.URL})
	defer server.Close()
	now := time.Now().UTC()
	owner := insertTestUser(t, db, "doc-owner@example.com", "Owner", store.UserStatusActive, now)
	guest := insertTestUser(t, db, "doc-guest@example.com", "Guest", store.UserStatusActive, now)
	project := insertProjectFixture(t, db, projectFixtureInput{Owner: owner, Name: "Private project", UpdatedAt: now})
	ownerCookie, guestCookie := loginAsUser(t, server, owner.Email), loginAsUser(t, server, guest.Email)
	response, body := postJSON(t, server, "/api/client/projects/"+project.ID+"/documents", map[string]any{"kind": "document", "document_type": "markdown", "title": "Private title"}, ownerCookie)
	if response.StatusCode != 201 {
		t.Fatalf("create %d %#v", response.StatusCode, body)
	}
	id := requireDocumentResponseData(t, body)["id"].(string)
	endpoint := "/api/client/documents/" + id
	response, _ = getJSON(t, server, endpoint, guestCookie)
	if response.StatusCode != 404 {
		t.Fatal("uninitialized source was exposed")
	}
	response, _ = postJSON(t, server, endpoint+"/external-session", map[string]any{}, guestCookie)
	if response.StatusCode != 404 || created != 0 {
		t.Fatal("link recipient initialized a project resource")
	}
	response, body = postJSON(t, server, endpoint+"/external-session", map[string]any{}, ownerCookie)
	if response.StatusCode != 200 {
		t.Fatalf("initialize %d %#v", response.StatusCode, body)
	}
	response, body = getJSON(t, server, endpoint, guestCookie)
	if response.StatusCode != 200 {
		t.Fatalf("reference %d %#v", response.StatusCode, body)
	}
	metadata := requireDocumentResponseData(t, body)
	if metadata["shared_only"] != true || metadata["project_id"] != "" || metadata["title"] != "" || metadata["file_type"] != "md" {
		t.Fatal("private directory metadata exposed", metadata)
	}
	response, body = postJSON(t, server, endpoint+"/external-session", map[string]any{}, guestCookie)
	if response.StatusCode != 200 || requireSuccess(t, body)["url"] != provider.URL+"/studio/?md="+remoteID || created != 1 {
		t.Fatalf("provider reference %d %#v", response.StatusCode, body)
	}
	for _, suffix := range []string{"/download", "/original", "/external-source"} {
		response, _ = getJSON(t, server, endpoint+suffix, guestCookie)
		if response.StatusCode != 404 {
			t.Fatalf("private source endpoint %s = %d", suffix, response.StatusCode)
		}
	}
	response, _ = patchJSON(t, server, endpoint, map[string]any{"title": "Changed", "expected_version": 1}, guestCookie)
	if response.StatusCode != 404 {
		t.Fatal("recipient changed directory metadata")
	}
	if db.Migrator().HasTable("document_share_grants") || db.Migrator().HasTable("document_message_access") {
		t.Fatal("chat document authorization storage exists")
	}
}

func TestHTTPDocumentWorkspaceHasNoLegacyBridgeRoutes(t *testing.T) {
	server, _ := newTestRouter(t)
	defer server.Close()
	for _, endpoint := range []string{"/internal/magicdoc/sessions/old/content", "/internal/magicdoc/imports/old/hash/docx"} {
		response, _ := getJSON(t, server, endpoint)
		if response.StatusCode != 404 {
			t.Fatalf("retired route %s = %d", endpoint, response.StatusCode)
		}
	}
}
