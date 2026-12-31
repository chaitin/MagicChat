package client

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"app/internal/application/account"
	contactapp "app/internal/application/contact"

	"github.com/labstack/echo/v4"
)

type meetingTargetsStub struct {
	contactapp.ClientService
	query   contactapp.MeetingTargetQuery
	members bool
	calls   int
}

func (s *meetingTargetsStub) ListMeetingTargets(_ context.Context, q contactapp.MeetingTargetQuery) (contactapp.MeetingTargetPage, error) {
	s.query, s.calls = q, s.calls+1
	return contactapp.MeetingTargetPage{Items: []contactapp.MeetingTarget{}}, nil
}

func (s *meetingTargetsStub) ListMeetingMembers(_ context.Context, q contactapp.MeetingTargetQuery) (contactapp.MeetingMemberPage, error) {
	s.query, s.calls, s.members = q, s.calls+1, true
	return contactapp.MeetingMemberPage{UserIDs: []string{}}, nil
}

func TestMeetingTargetRoutesPreservePagingAndRequireAccount(t *testing.T) {
	for _, tc := range []struct {
		path    string
		auth    bool
		status  int
		want    contactapp.MeetingTargetQuery
		members bool
	}{
		{path: "/rtc/targets?kind=user&keyword=Alice&offset=20&limit=10", auth: true, status: 200, want: contactapp.MeetingTargetQuery{AccountID: "me", Kind: "user", Keyword: "Alice", Offset: 20, Limit: 10}},
		{path: "/rtc/targets/group-id/members?offset=40", auth: true, status: 200, want: contactapp.MeetingTargetQuery{AccountID: "me", GroupID: "group-id", Offset: 40, Limit: 20}, members: true},
		{path: "/rtc/targets?kind=group", status: 401},
		{path: "/rtc/targets/group-id/members", status: 401},
		{path: "/rtc/targets?offset=wrong", auth: true, status: 400},
		{path: "/rtc/targets/group-id/members?limit=wrong", auth: true, status: 400},
	} {
		t.Run(tc.path, func(t *testing.T) {
			stub := &meetingTargetsStub{}
			e := echo.New()
			group := e.Group("")
			group.Use(func(next echo.HandlerFunc) echo.HandlerFunc {
				return func(c echo.Context) error {
					if tc.auth {
						c.Set(currentAccountKey, account.Account{ID: "me"})
					}
					return next(c)
				}
			})
			NewContactAPI(stub).RegisterRoutes(group)
			rec := httptest.NewRecorder()
			e.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, tc.path, nil))
			if rec.Code != tc.status || rec.Header().Get("Cache-Control") != "no-store" {
				t.Fatalf("status=%d headers=%v body=%s", rec.Code, rec.Header(), rec.Body)
			}
			if tc.status == 200 {
				if stub.calls != 1 || stub.query != tc.want || stub.members != tc.members {
					t.Fatalf("calls=%d query=%#v members=%v", stub.calls, stub.query, stub.members)
				}
			} else if stub.calls != 0 {
				t.Fatalf("unexpected service call: %#v", stub.query)
			}
		})
	}
}
