package client

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"app/internal/application/account"
	"github.com/labstack/echo/v4"
)

func TestDocumentWorkspaceRequiresBearerAndRestrictsRedirects(t *testing.T) {
	for _, tt := range []struct {
		path, auth string
		status     int
	}{{"/documents", "Bearer native-token", 303}, {"/documents/spreadsheet/123", "Bearer native-token", 303}, {"//other.example/documents", "Bearer native-token", 400}, {"https://other.example/documents", "Bearer native-token", 400}, {"/chat", "Bearer native-token", 400}, {"/documents", "", 401}} {
		t.Run(tt.path+tt.auth, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "https://chat.example/api/client/auth/document-session?path="+url.QueryEscape(tt.path), nil)
			if tt.auth != "" {
				req.Header.Set("Authorization", tt.auth)
			}
			req.AddCookie(&http.Cookie{Name: UserSessionCookieName, Value: "cookie-only"})
			recorder := httptest.NewRecorder()
			c := echo.New().NewContext(req, recorder)
			c.Set(currentSessionKey, account.AuthenticatedSession{ID: "session-id", Account: account.Account{ID: "user-id"}})
			if err := (&AccountAPI{accounts: documentSessionAccount{}}).documentWorkspace(c); err != nil {
				t.Fatal(err)
			}
			if recorder.Code != tt.status {
				t.Fatalf("%d %s", recorder.Code, recorder.Body.String())
			}
			if tt.status == 303 {
				cookies := recorder.Result().Cookies()
				if len(cookies) != 1 || !cookies[0].HttpOnly || cookies[0].Value != "browser-token" || recorder.Header().Get("Location") != tt.path {
					t.Fatal("invalid browser session handoff")
				}
			}
		})
	}
}

type documentSessionAccount struct{ *fakeAccountService }

func (documentSessionAccount) CreateDocumentBrowserSession(context.Context, string) (account.SessionCredential, error) {
	return account.SessionCredential{Token: "browser-token", ExpiresAt: time.Now().Add(time.Hour)}, nil
}
