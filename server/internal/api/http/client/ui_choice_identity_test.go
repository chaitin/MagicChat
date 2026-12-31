package client

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"app/internal/application/account"
	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
)

func TestChoiceRequestsStayBoundToTheCapturedAccount(t *testing.T) {
	for _, operation := range []string{"query", "submit"} {
		for _, expected := range []string{"original-account", "current-account", ""} {
			t.Run(operation+"/"+expected, func(t *testing.T) {
				stub := &messageServiceStub{}
				api := NewMessageAPI(stub, nil)
				method, body := http.MethodPost, `{"message_ids":["`+uuid.NewString()+`"]}`
				handler := api.listChoiceSnapshots
				if operation == "submit" {
					method, body, handler = http.MethodPut, `{"option_ids":["a"]}`, api.submitChoiceResponse
				}
				req := httptest.NewRequest(method, "/", strings.NewReader(body))
				req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
				req.Header.Set("X-MagicChat-User-ID", expected)
				rec := httptest.NewRecorder()
				c := echo.New().NewContext(req, rec)
				c.Set(currentAccountKey, account.Account{ID: "current-account"})
				c.SetParamNames("conversation_id", "message_id")
				c.SetParamValues(uuid.NewString(), uuid.NewString())
				if err := handler(c); err != nil {
					t.Fatal(err)
				}
				if expected == "original-account" {
					if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), `"account_mismatch"`) || stub.submitChoiceResponseCommand.AccountID != "" || stub.listChoiceSnapshotsCommand.AccountID != "" {
						t.Fatalf("mismatched account reached private choice service: status=%d body=%s", rec.Code, rec.Body.String())
					}
				} else if rec.Code != http.StatusOK {
					t.Fatalf("same-account or existing caller rejected: status=%d body=%s", rec.Code, rec.Body.String())
				}
			})
		}
	}
}
