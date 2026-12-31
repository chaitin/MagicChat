package oidcprovider

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"app/internal/store"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type integrationFixture struct {
	*fixture
	group                   store.Conversation
	other                   store.User
	project                 store.Project
	userToken, machineToken string
}

func integrationSetup(t *testing.T) *integrationFixture {
	t.Helper()
	f := setup(t)
	if f.db.Dialector.Name() == "sqlite" {
		if err := f.db.AutoMigrate(&store.AppSettings{}, &store.UserBlock{}, &store.Conversation{}, &store.ConversationMember{}, &store.Project{}, &store.ProjectGroup{}); err != nil {
			t.Fatal(err)
		}
	}
	other := store.User{ID: uuid.NewString(), Name: "Bob", Email: "bob@private.test", Status: store.UserStatusActive}
	group := store.Conversation{ID: uuid.NewString(), Name: "Team", Kind: store.ConversationKindGroup, Status: store.ConversationStatusActive, PostingPolicy: store.ConversationPostingPolicyOpen, CreatedByUserID: f.user.ID, Visibility: store.ConversationVisibilityPrivate}
	project := store.Project{ID: uuid.NewString(), Name: "Project", OwnerUserID: f.user.ID, CreatedByUserID: f.user.ID}
	for _, value := range []any{&other, &group, &project, &store.AppSettings{ID: store.AppSettingsID},
		&store.ConversationMember{ConversationID: group.ID, MemberType: store.ConversationMemberTypeUser, MemberID: f.user.ID, Role: "owner"},
	} {
		if err := f.db.Clauses(clause.OnConflict{DoNothing: true}).Create(value).Error; err != nil {
			t.Fatal(err)
		}
	}
	f.s.Config.Clients[0].Scopes = []string{"openid", "profile", "directory.users.read", "directory.groups.read", "messages.documents.send"}
	f.s.Config.Clients[0].ServiceScopes = []string{"identity.sessions.check", "directory.memberships.check", "directory.projects.check"}
	q := authorizeQuery()
	q.Set("scope", strings.Join(f.s.Config.Clients[0].Scopes, " "))
	rec := f.authorize(t, q)
	u, _ := url.Parse(rec.Header().Get("Location"))
	if u.Query().Get("code") == "" {
		t.Fatalf("authorize: %s %s", rec.Body.String(), rec.Header().Get("Location"))
	}
	user := f.exchange(t, u.Query().Get("code"))["access_token"].(string)
	machine := tokens(t, f.post(t, "/oidc/token", url.Values{"grant_type": {"client_credentials"}, "scope": {strings.Join(f.s.Config.Clients[0].ServiceScopes, " ")}}))["access_token"].(string)
	return &integrationFixture{f, group, other, project, user, machine}
}
func integrationRequest(handler http.HandlerFunc, method, path, token, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, "https://chat.example"+path, strings.NewReader(body))
	r.Header.Set("Authorization", "Bearer "+token)
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	handler(w, r)
	return w
}
func checkResponse(t *testing.T, r *httptest.ResponseRecorder, status int) map[string]any {
	t.Helper()
	if r.Code != status {
		t.Fatalf("status %d, want %d: %s", r.Code, status, r.Body.String())
	}
	var data map[string]any
	if err := json.Unmarshal(r.Body.Bytes(), &data); err != nil {
		t.Fatal(err)
	}
	return data
}
func TestIntegrationDirectoriesHonorVisibilityAndTokenClasses(t *testing.T) {
	f := integrationSetup(t)
	w := integrationRequest(f.s.DirectoryUsers, "GET", "/integrations/v1/users?limit=1", f.userToken, "")
	data := checkResponse(t, w, 200)
	if len(data["items"].([]any)) != 1 || data["next_cursor"] == "" {
		t.Fatalf("pagination: %s", w.Body.String())
	}
	next := integrationRequest(f.s.DirectoryUsers, "GET", "/integrations/v1/users?limit=1&cursor="+data["next_cursor"].(string), f.userToken, "")
	checkResponse(t, next, 200)
	checkResponse(t, integrationRequest(f.s.DirectoryUsers, "GET", "/users?limit=1&query=Bob&cursor="+data["next_cursor"].(string), f.userToken, ""), 400)
	exact := checkResponse(t, integrationRequest(f.s.DirectoryUsers, "GET", "/users?ids="+f.other.ID+"&ids="+uuid.NewString(), f.userToken, ""), 200)["items"].([]any)
	if len(exact) != 1 || exact[0].(map[string]any)["sub"] != f.other.ID {
		t.Fatal("exact user filter failed")
	}
	checkResponse(t, integrationRequest(f.s.DirectoryUsers, "GET", "/users?ids="+f.other.ID+"&query=Bob", f.userToken, ""), 400)
	light := checkResponse(t, integrationRequest(f.s.DirectoryGroups, "GET", "/groups?fields=id,member&ids="+f.group.ID, f.userToken, ""), 200)["items"].([]any)
	if len(light) != 1 || len(light[0].(map[string]any)) != 2 || light[0].(map[string]any)["id"] != f.group.ID {
		t.Fatal("invalid lightweight group list")
	}

	if strings.Contains(w.Body.String(), "private.test") || strings.Contains(next.Body.String(), "email") || strings.Contains(next.Body.String(), "phone") {
		t.Fatal("private fields leaked")
	}
	for _, handler := range []http.HandlerFunc{f.s.DirectoryUsers, f.s.DirectoryGroups, f.s.DirectoryProjects} {
		checkResponse(t, integrationRequest(handler, "GET", "/integrations/v1/users", f.machineToken, ""), 401)
	}
	checkResponse(t, integrationRequest(f.s.DirectoryUsers, "GET", "/integrations/v1/users?limit=101", f.userToken, ""), 400)
	checkResponse(t, integrationRequest(f.s.DirectoryUsers, "GET", "/integrations/v1/users?cursor=invalid", f.userToken, ""), 400)
	checkResponse(t, integrationRequest(f.s.DirectoryUsers, "GET", "/integrations/v1/users?query=%25", f.userToken, ""), 200)
	listed := integrationRequest(f.s.DirectoryUsers, "GET", "/integrations/v1/users?query=Bob", f.userToken, "")
	if len(checkResponse(t, listed, 200)["items"].([]any)) != 1 {
		t.Fatal("friend missing")
	}
	r := httptest.NewRequest("GET", "https://chat.example/integrations/v1/users", nil)
	r.Header.Set("Authorization", "Bearer "+f.userToken)
	r.Header.Set("Origin", "https://docs.example")
	blocked := httptest.NewRecorder()
	f.s.DirectoryUsers(blocked, r)
	checkResponse(t, blocked, 403)
	f.s.Config.Clients[0].Scopes = []string{"openid"}
	checkResponse(t, integrationRequest(f.s.DirectoryUsers, "GET", "/integrations/v1/users", f.userToken, ""), 401)
}
func TestIntegrationRelationshipsRequireClientCandidatesAndCurrentMembership(t *testing.T) {
	f := integrationSetup(t)
	sid := f.s.SID("magicdoc", f.parent.ID)
	groupBody := fmt.Sprintf(`{"checks":[{"subject":%q,"sid":%q,"group_id":%q}]}`, f.user.ID, sid, f.group.ID)
	projectBody := fmt.Sprintf(`{"checks":[{"subject":%q,"sid":%q,"project_id":%q}]}`, f.user.ID, sid, f.project.ID)
	active := func(handler http.HandlerFunc, body string, want bool) {
		t.Helper()
		w := integrationRequest(handler, "POST", "/integrations/v1/check", f.machineToken, body)
		data := checkResponse(t, w, 200)
		list, field := "items", "member"
		if strings.Contains(body, "project_id") {
			list, field = "checks", "active"
		}
		if data[list].([]any)[0].(map[string]any)[field] != want {
			t.Fatalf("relationship: %s", w.Body.String())
		}
	}
	active(f.s.MembershipsCheck, groupBody, true)
	checkResponse(t, integrationRequest(f.s.DirectoryGroups, "GET", "/integrations/v1/groups", f.userToken, ""), 200)
	active(f.s.MembershipsCheck, groupBody, true)
	active(f.s.ProjectRelationshipsCheck, projectBody, false)
	checkResponse(t, integrationRequest(f.s.DirectoryProjects, "GET", "/integrations/v1/projects", f.userToken, ""), 200)
	active(f.s.ProjectRelationshipsCheck, projectBody, true)
	checkResponse(t, integrationRequest(f.s.MembershipsCheck, "POST", "/integrations/v1/check", f.userToken, groupBody), 401)
	if err := f.db.Model(&store.ConversationMember{}).Where("conversation_id = ? AND member_type = ? AND member_id = ?", f.group.ID, store.ConversationMemberTypeUser, f.user.ID).Update("left_at", time.Now().UTC()).Error; err != nil {
		t.Fatal(err)
	}
	active(f.s.MembershipsCheck, groupBody, false)
	// Another client cannot use parent/candidate state from this one.
	badSID := strings.Replace(groupBody, sid, strings.Repeat("a", 64), 1)
	active(f.s.MembershipsCheck, badSID, false)
	if err := f.db.Delete(&store.UserSession{}, "id = ?", f.parent.ID).Error; err != nil {
		t.Fatal(err)
	}
	active(f.s.ProjectRelationshipsCheck, projectBody, false)
}
func TestIntegrationRelationCandidatesExpireAndUnapprovedObjectsAreIndistinguishable(t *testing.T) {
	f := integrationSetup(t)
	checkResponse(t, integrationRequest(f.s.DirectoryProjects, "GET", "/projects", f.userToken, ""), 200)
	if err := f.db.Model(&store.OIDCRecord{}).Where("kind = ?", "integration_candidate").Update("expires_at", time.Now().UTC().Add(-time.Second)).Error; err != nil {
		t.Fatal(err)
	}
	body := fmt.Sprintf(`{"checks":[{"subject":%q,"sid":%q,"project_id":%q}]}`, f.user.ID, f.s.SID("magicdoc", f.parent.ID), f.project.ID)
	w := integrationRequest(f.s.ProjectRelationshipsCheck, "POST", "/check", f.machineToken, body)
	if checkResponse(t, w, 200)["checks"].([]any)[0].(map[string]any)["active"] != false {
		t.Fatal("expired candidate accepted")
	}
	checkResponse(t, integrationRequest(f.s.MembershipsCheck, "POST", "/check", f.machineToken, `{"checks":[]}`), 400)
	checkResponse(t, integrationRequest(f.s.MembershipsCheck, "POST", "/check", f.machineToken, `{"checks":[],"unknown":true}`), 400)
}
func TestIntegrationRateBudgetIsSharedInDatabase(t *testing.T) {
	f := integrationSetup(t)
	now := time.Now().UTC()
	// Prime this minute's counter rather than issuing 120 expensive directory requests.
	w := integrationRequest(f.s.DirectoryUsers, "GET", "/users", f.userToken, "")
	checkResponse(t, w, 200)
	if err := f.db.Model(&store.OIDCRecord{}).Where("kind = ? AND expires_at > ?", "integration_rate", now).Update("payload", "120").Error; err != nil {
		t.Fatal(err)
	}
	limited := integrationRequest(f.s.DirectoryGroups, "GET", "/groups", f.userToken, "")
	checkResponse(t, limited, 429)
	if limited.Header().Get("Retry-After") == "" {
		t.Fatal("missing retry hint")
	}
}

func TestIntegrationGroupsUseUserMembershipWithoutApplication(t *testing.T) {
	f := integrationSetup(t)
	data := checkResponse(t, integrationRequest(f.s.DirectoryGroups, "GET", "/groups", f.userToken, ""), 200)
	if len(data["items"].([]any)) != 1 || data["items"].([]any)[0].(map[string]any)["can_notify"] != true {
		t.Fatal("group without app unavailable")
	}
	if err := f.db.Model(&store.ConversationMember{}).Where("conversation_id=? AND member_id=?", f.group.ID, f.user.ID).Update("left_at", time.Now()).Error; err != nil {
		t.Fatal(err)
	}
	data = checkResponse(t, integrationRequest(f.s.DirectoryGroups, "GET", "/groups", f.userToken, ""), 200)
	if len(data["items"].([]any)) != 0 {
		t.Fatal("former member still sees group")
	}
	if err := f.db.Model(&store.ConversationMember{}).Where("conversation_id=? AND member_id=?", f.group.ID, f.user.ID).Update("left_at", nil).Error; err != nil {
		t.Fatal(err)
	}
	if err := f.db.Model(&store.Conversation{}).Where("id=?", f.group.ID).Update("status", "dissolved").Error; err != nil {
		t.Fatal(err)
	}
	data = checkResponse(t, integrationRequest(f.s.DirectoryGroups, "GET", "/groups", f.userToken, ""), 200)
	if len(data["items"].([]any)) != 0 {
		t.Fatal("dissolved group returned")
	}
}

func TestIntegrationStorageOutagesAreRetryableNotInvalidCredentials(t *testing.T) {
	for _, table := range []string{"oidc_records", "user_sessions", "users"} {
		t.Run(table, func(t *testing.T) {
			f := integrationSetup(t)
			if err := f.db.Callback().Query().Before("gorm:query").Register("test:identity-outage", func(tx *gorm.DB) {
				if tx.Statement.Table == table {
					tx.AddError(errors.New("injected database outage"))
				}
			}); err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { f.db.Callback().Query().Remove("test:identity-outage") })
			w := integrationRequest(f.s.DirectoryUsers, "GET", "/integrations/v1/users", f.userToken, "")
			data := checkResponse(t, w, 503)
			if data["code"] != "temporarily_unavailable" || data["request_id"] == "" || w.Header().Get("WWW-Authenticate") != "" {
				t.Fatalf("outage revoked the caller: %s", w.Body.String())
			}
		})
	}
}

func TestIntegrationRateBudgetIsolatesUsersAndSurvivesProviderRestart(t *testing.T) {
	f := integrationSetup(t)
	checkResponse(t, integrationRequest(f.s.DirectoryUsers, "GET", "/users", f.userToken, ""), 200)
	if err := f.db.Model(&store.OIDCRecord{}).Where("kind = ?", "integration_rate").Update("payload", "120").Error; err != nil {
		t.Fatal(err)
	}
	checkResponse(t, integrationRequest(f.s.DirectoryGroups, "GET", "/groups", f.userToken, ""), 429)
	parent := store.UserSession{ID: uuid.NewString(), UserID: f.other.ID, TokenHash: uuid.NewString(), CreatedAt: time.Now(), LastSeenAt: time.Now(), ExpiresAt: time.Now().Add(time.Hour)}
	if err := f.db.Create(&parent).Error; err != nil {
		t.Fatal(err)
	}
	other := *f.fixture
	other.parent = parent
	other.user = f.other
	query := authorizeQuery()
	query.Set("scope", strings.Join(f.s.Config.Clients[0].Scopes, " "))
	authorized := other.authorize(t, query)
	location, _ := url.Parse(authorized.Header().Get("Location"))
	userToken := other.exchange(t, location.Query().Get("code"))["access_token"].(string)
	restarted, err := New(f.db, f.s.Config)
	if err != nil {
		t.Fatal(err)
	}
	checkResponse(t, integrationRequest(restarted.DirectoryUsers, "GET", "/users", userToken, ""), 200)
	checkResponse(t, integrationRequest(restarted.DirectoryUsers, "GET", "/users", f.userToken, ""), 429)
}
