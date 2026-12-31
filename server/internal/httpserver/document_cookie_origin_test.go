package httpserver

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"app/internal/store"
)

func TestEditorCookieRequestCannotMutateAppDocuments(t *testing.T) {
	server, db := newTestRouter(t)
	defer server.Close()
	now := time.Now().UTC()
	owner := insertTestUser(t, db, "csrf-document@example.com", "Owner", store.UserStatusActive, now)
	project := insertProjectFixture(t, db, projectFixtureInput{Owner: owner, Name: "CSRF", UpdatedAt: now})
	cookie := loginAsUser(t, server, owner.Email)
	path := "/api/client/projects/" + project.ID + "/documents"
	for _, contentType := range []string{"text/plain", "application/json", "application/x-www-form-urlencoded"} {
		req, _ := http.NewRequest(http.MethodPost, server.URL+path, strings.NewReader(`{"kind":"folder","title":"Injected"}`))
		req.Host = "chat.example.test"
		req.Header.Set("Origin", "http://docs.example.test")
		req.Header.Set("Sec-Fetch-Site", "same-site")
		req.Header.Set("Sec-Fetch-Mode", "no-cors")
		req.Header.Set("Content-Type", contentType)
		req.AddCookie(cookie)
		res, err := server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != http.StatusForbidden {
			t.Fatalf("%s: %d", contentType, res.StatusCode)
		}
	}
	var count int64
	if err := db.Model(&store.Document{}).Count(&count).Error; err != nil || count != 0 {
		t.Fatal("editor mutated document metadata", count, err)
	}
	for _, bearer := range []bool{false, true} {
		req, _ := http.NewRequest(http.MethodPost, server.URL+path, strings.NewReader(`{"kind":"folder","title":"Trusted"}`))
		req.Host = "chat.example.test"
		req.Header.Set("Content-Type", "application/json")
		if bearer {
			req.Header.Set("Authorization", "Bearer "+cookie.Value)
		} else {
			req.Header.Set("Origin", "http://chat.example.test")
			req.AddCookie(cookie)
		}
		res, err := server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		var body map[string]any
		json.NewDecoder(res.Body).Decode(&body)
		res.Body.Close()
		if res.StatusCode != http.StatusCreated {
			t.Fatalf("trusted bearer=%v: %d %#v", bearer, res.StatusCode, body)
		}
	}
}
