package oidcprovider

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	messageapp "app/internal/application/message"
	"app/internal/auth"
	"app/internal/store"

	"github.com/google/uuid"
	"github.com/ory/fosite"
	"golang.org/x/time/rate"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const candidateTTL = 10 * time.Minute

// Integration endpoints use the same transaction as the authenticated provider.
// Candidates are short-lived object approvals, never cached permission grants.
type IntegrationDependencies struct {
	OpenDirect   func(context.Context, *gorm.DB, string, string) (string, error)
	ReceiveEvent func(context.Context, *gorm.DB, string, json.RawMessage) error

	SendNotification func(context.Context, *gorm.DB, NotificationCommand) (NotificationResult, func(), error)
}

func (s *Service) integrationAuth(w http.ResponseWriter, r *http.Request, scope string, user bool) (fosite.AccessRequester, bool) {
	securityHeaders(w)
	id := uuid.NewString()
	w.Header().Set("X-Request-ID", id)
	if r.Header.Get("Origin") != "" || r.Header.Get("Sec-Fetch-Site") != "" {
		fail(w, 403, "backend_only")
		return nil, false
	}
	if len(r.Header.Values("Authorization")) != 1 {
		w.Header().Set("WWW-Authenticate", `Bearer error="invalid_token"`)
		fail(w, 401, "invalid_token")
		return nil, false
	}
	req, err := s.Authenticate(r.Context(), bearer(r), "", user)
	if err != nil {
		slog.WarnContext(r.Context(), "integration authentication failed", "request_id", w.Header().Get("X-Request-ID"), "path", r.URL.Path)
		failIntegrationAuthentication(w, err)
		return nil, false
	}
	if !req.GetGrantedScopes().Has(scope) {
		slog.WarnContext(r.Context(), "integration scope denied", "request_id", w.Header().Get("X-Request-ID"), "client_id", req.GetClient().GetID(), "scope", scope)
		fail(w, 403, "insufficient_scope")
		return nil, false
	}
	// Renewal batches need an independent, non-serializing budget: 100/s
	// sustained for the requested combined load, with room for a 100-call burst.
	if scope == "identity.sessions.check" || scope == "directory.memberships.check" || scope == "directory.relationships.check" {
		client := req.GetClient().GetID()
		limiter, ok := s.renewalLimits.Load(client)
		if !ok {
			limiter, _ = s.renewalLimits.LoadOrStore(client, rate.NewLimiter(200, 200))
		}
		if !limiter.(*rate.Limiter).Allow() {
			w.Header().Set("Retry-After", "1")
			fail(w, 429, "rate_limited")
			return nil, false
		}
		return req, true
	}
	// Per-client/user budgets survive replica changes without serializing every
	// user's directory searches and notifications on one client-wide write row.
	db := s.Storage.db(r.Context())
	now := time.Now().UTC()
	key := auth.HashSessionToken(fmt.Sprintf("integration-rate:%s:%s:%d", req.GetClient().GetID(), req.GetSession().GetSubject(), now.Unix()/60))
	row := store.OIDCRecord{Kind: "integration_rate", Key: key, ClientID: req.GetClient().GetID(), Active: true, ExpiresAt: now.Add(2 * time.Minute), Payload: "1"}
	result := db.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "kind"}, {Name: "key"}}, DoUpdates: clause.Assignments(map[string]any{"payload": gorm.Expr("CAST(CAST(oidc_records.payload AS integer) + 1 AS text)")}), Where: clause.Where{Exprs: []clause.Expression{clause.Expr{SQL: "CAST(oidc_records.payload AS integer) < 120"}}}}).Create(&row)
	if result.Error != nil {
		fail(w, 500, "server_error")
		return nil, false
	}
	if result.RowsAffected == 0 {
		w.Header().Set("Retry-After", strconv.FormatInt(60-now.Unix()%60, 10))
		fail(w, 429, "rate_limited")
		return nil, false
	}
	if err := db.Where("kind IN ? AND client_id = ? AND expires_at < ?", []string{"integration_rate", "integration_candidate"}, req.GetClient().GetID(), now).Delete(&store.OIDCRecord{}).Error; err != nil {
		fail(w, 500, "server_error")
		return nil, false
	}
	return req, true
}

func failIntegrationAuthentication(w http.ResponseWriter, err error) {
	var storageErr *providerStorageError
	if errors.As(err, &storageErr) {
		fail(w, 503, "temporarily_unavailable")
		return
	}
	w.Header().Set("WWW-Authenticate", `Bearer error="invalid_token"`)
	fail(w, 401, "invalid_token")
}

type directoryPage struct {
	Query, After  string
	Limit         int
	IDs           []string
	Light         bool
	cursorBinding string
}

func (s *Service) parseDirectoryPage(r *http.Request, req fosite.AccessRequester, resource string) (directoryPage, error) {
	q, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		return directoryPage{}, err
	}
	for k, v := range q {
		if k == "ids" && resource != "projects" {
			continue
		}
		if len(v) != 1 || (k != "query" && k != "cursor" && k != "limit" && !(resource == "groups" && k == "fields")) {
			return directoryPage{}, fmt.Errorf("query")
		}
	}
	p := directoryPage{Query: strings.TrimSpace(q.Get("query")), Limit: 50}
	if !utf8.ValidString(p.Query) || len(p.Query) > 200 {
		return p, fmt.Errorf("query")
	}
	if raw := q.Get("limit"); raw != "" {
		n, e := strconv.Atoi(raw)
		if e != nil || n < 1 || n > 100 {
			return p, fmt.Errorf("limit")
		}
		p.Limit = n
	}
	p.IDs = q["ids"]
	if len(p.IDs) > 100 || (len(p.IDs) > 0 && q.Has("query")) {
		return p, fmt.Errorf("ids")
	}
	for _, id := range p.IDs {
		if !validUUID(id) {
			return p, fmt.Errorf("ids")
		}
	}
	slices.Sort(p.IDs)
	p.IDs = slices.Compact(p.IDs)
	if q.Has("fields") && q.Get("fields") != "id,member" {
		return p, fmt.Errorf("fields")
	}
	p.Light = q.Get("fields") != ""
	reg, _ := s.Storage.Registration(req.GetClient().GetID())
	binding, _ := json.Marshal([]any{reg.ID, reg.Generation, req.GetSession().GetSubject(), resource, p.Query, p.IDs, p.Light, p.Limit})
	p.cursorBinding = string(binding)
	if raw := q.Get("cursor"); raw != "" {
		if len(raw) != 91 {
			return p, fmt.Errorf("cursor")
		}
		v, e := base64.RawURLEncoding.DecodeString(raw)
		if e != nil || len(v) != 68 || !validUUID(string(v[:36])) || !hmac.Equal(v[36:], s.signDirectoryCursor(p, string(v[:36]))) {
			return p, fmt.Errorf("cursor")
		}
		p.After = string(v[:36])
	}
	return p, nil
}
func (s *Service) signDirectoryCursor(p directoryPage, id string) []byte {
	mac := hmac.New(sha256.New, s.secret)
	mac.Write([]byte("directory-cursor-v1\x00" + p.cursorBinding + "\x00" + id))
	return mac.Sum(nil)
}
func (s *Service) pageCursor(p directoryPage, id string) string {
	return base64.RawURLEncoding.EncodeToString(append([]byte(id), s.signDirectoryCursor(p, id)...))
}
func validUUID(raw string) bool { v, e := uuid.Parse(raw); return e == nil && v.String() == raw }
func pageQuery(db *gorm.DB, column, name string, p directoryPage) *gorm.DB {
	if len(p.IDs) > 0 {
		db = db.Where(column+" IN ?", p.IDs)
	}
	if p.After != "" {
		db = db.Where(column+" > ?", p.After)
	}
	if p.Query != "" {
		pattern := "%" + strings.NewReplacer("!", "!!", "%", "!%", "_", "!_").Replace(strings.ToLower(p.Query)) + "%"
		if column == "users.id" {
			db = db.Where("LOWER(users.name) LIKE ? ESCAPE '!' OR LOWER(users.email) = ?", pattern, strings.ToLower(p.Query))
		} else {
			db = db.Where("LOWER("+name+") LIKE ? ESCAPE '!'", pattern)
		}
	}
	return db.Order(column + " ASC").Limit(p.Limit + 1)
}
func (s *Service) directoryUsers(db *gorm.DB, actor string) *gorm.DB {
	return db.Model(&store.User{}).Where("users.status = ?", store.UserStatusActive)
}
func (s *Service) groupMember(db *gorm.DB, subject, group string) *gorm.DB {
	return db.Model(&store.ConversationMember{}).Joins("JOIN conversations gc ON gc.id = conversation_members.conversation_id").
		Joins("JOIN users gu ON gu.id = conversation_members.member_id AND gu.status = ?", store.UserStatusActive).
		Where("gc.id = ? AND gc.kind = ? AND gc.status = ? AND member_type = ? AND member_id = ? AND left_at IS NULL", group, store.ConversationKindGroup, store.ConversationStatusActive, store.ConversationMemberTypeUser, subject)
}
func (s *Service) projectMember(db *gorm.DB, subject, project string) *gorm.DB {
	groups := db.Model(&store.ProjectGroup{}).Select("1").Joins("JOIN conversations gc ON gc.id = project_groups.conversation_id").
		Joins("JOIN conversation_members cm ON cm.conversation_id = gc.id").
		Where("project_groups.project_id = projects.id AND gc.kind = ? AND gc.status = ? AND cm.member_type = ? AND cm.member_id = ? AND cm.left_at IS NULL", store.ConversationKindGroup, store.ConversationStatusActive, store.ConversationMemberTypeUser, subject)
	active := db.Model(&store.User{}).Select("1").Where("id = ? AND status = ?", subject, store.UserStatusActive)
	return db.Model(&store.Project{}).Where("projects.id = ? AND EXISTS (?)", project, active).Where("owner_user_id = ? OR EXISTS (?)", subject, groups)
}
func (s *Service) rememberCandidate(ctx context.Context, req fosite.AccessRequester, kind, id string) error {
	sess := req.GetSession().(*Session)
	reg, _ := s.Storage.Registration(req.GetClient().GetID())
	key := auth.HashSessionToken(fmt.Sprintf("%s:%s:%s:%s:%s:%d", req.GetClient().GetID(), sess.Subject, sess.ParentID, kind, id, reg.Generation))
	row := store.OIDCRecord{Kind: "integration_candidate", Key: key, ClientID: req.GetClient().GetID(), Subject: sess.Subject, ParentID: sess.ParentID, RequestID: kind + ":" + id, Active: true, ExpiresAt: time.Now().UTC().Add(candidateTTL), Payload: "{}"}
	return s.Storage.db(ctx).Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "kind"}, {Name: "key"}}, DoUpdates: clause.AssignmentColumns([]string{"active", "expires_at"})}).Create(&row).Error
}
func (s *Service) candidate(ctx context.Context, client, subject, parent, kind, id string) (bool, error) {
	reg, _ := s.Storage.Registration(client)
	key := auth.HashSessionToken(fmt.Sprintf("%s:%s:%s:%s:%s:%d", client, subject, parent, kind, id, reg.Generation))
	var n int64
	err := s.Storage.db(ctx).Model(&store.OIDCRecord{}).Where("kind = ? AND key = ? AND active = ? AND expires_at > ?", "integration_candidate", key, true, time.Now().UTC()).Count(&n).Error
	return n > 0, err
}
func (s *Service) DirectoryUsers(w http.ResponseWriter, r *http.Request) {
	req, ok := s.integrationAuth(w, r, "directory.users.read", true)
	if !ok {
		return
	}
	p, err := s.parseDirectoryPage(r, req, "users")
	if err != nil {
		fail(w, 400, "invalid_request")
		return
	}
	db := s.Storage.db(r.Context())
	var rows []store.User
	if err := pageQuery(s.directoryUsers(db, req.GetSession().GetSubject()), "users.id", "users.name", p).Select("users.id", "users.name", "users.avatar", "users.status").Find(&rows).Error; err != nil {
		fail(w, 500, "server_error")
		return
	}
	next := ""
	if len(rows) > p.Limit {
		rows = rows[:p.Limit]
		next = s.pageCursor(p, rows[len(rows)-1].ID)
	}
	ids := make([]string, 0, len(rows))
	for _, u := range rows {
		ids = append(ids, u.ID)
	}
	notifiable, err := s.notifiableUsers(db, req.GetClient().GetID(), req.GetSession().GetSubject(), ids)
	if err != nil {
		fail(w, 500, "server_error")
		return
	}
	items := make([]map[string]any, 0, len(rows))
	for _, u := range rows {
		items = append(items, map[string]any{"sub": u.ID, "name": u.Name, "avatar": s.picture(u.Avatar), "active": true, "can_share": true, "can_notify": notifiable[u.ID]})
	}
	writeJSON(w, 200, map[string]any{"items": items, "next_cursor": next})
}

// Advisory eligibility; Message service rechecks the live actor and recipient policy.
func (s *Service) notifiableUsers(db *gorm.DB, client, actor string, ids []string) (map[string]bool, error) {
	out := map[string]bool{}
	reg, _ := s.Storage.Registration(client)
	if len(ids) == 0 || !(contains(reg.Scopes, "messages.documents.send") || contains(reg.Scopes, "messages.notifications.send")) {
		return out, nil
	}
	var blocks []store.UserBlock
	err := db.Where("(blocker_user_id = ? AND blocked_user_id IN ?) OR (blocked_user_id = ? AND blocker_user_id IN ?)", actor, ids, actor, ids).Find(&blocks).Error
	if err != nil {
		return nil, err
	}
	for _, id := range ids {
		out[id] = true
	}
	for _, block := range blocks {
		if block.BlockerUserID == actor {
			delete(out, block.BlockedUserID)
		} else {
			delete(out, block.BlockerUserID)
		}
	}
	return out, nil
}

func (s *Service) picture(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || raw == "" || u.User != nil {
		return ""
	}
	base, _ := url.Parse(s.Config.Issuer)
	u = base.ResolveReference(u)
	if u.Scheme != "http" && u.Scheme != "https" {
		return ""
	}
	return u.String()
}
func (s *Service) DirectoryGroups(w http.ResponseWriter, r *http.Request) {
	req, ok := s.integrationAuth(w, r, "directory.groups.read", true)
	if !ok {
		return
	}
	p, err := s.parseDirectoryPage(r, req, "groups")
	if err != nil {
		fail(w, 400, "invalid_request")
		return
	}
	db := s.Storage.db(r.Context())
	actor := req.GetSession().GetSubject()
	var rows []store.Conversation
	membership := db.Model(&store.ConversationMember{}).Select("1").Where("conversation_id = conversations.id AND member_type = ? AND member_id = ? AND left_at IS NULL", store.ConversationMemberTypeUser, actor)
	reg, _ := s.Storage.Registration(req.GetClient().GetID())
	q := db.Model(&store.Conversation{}).Where("kind = ? AND status = ? AND EXISTS (?)", store.ConversationKindGroup, store.ConversationStatusActive, membership)
	columns := []string{"conversations.id"}
	if !p.Light {
		columns = append(columns, "conversations.name", "conversations.avatar", "conversations.posting_policy")
	}
	if err := pageQuery(q, "conversations.id", "conversations.name", p).Select(columns).Find(&rows).Error; err != nil {
		fail(w, 500, "server_error")
		return
	}
	next := ""
	if len(rows) > p.Limit {
		rows = rows[:p.Limit]
		next = s.pageCursor(p, rows[len(rows)-1].ID)
	}
	items := make([]map[string]any, 0, len(rows))
	for _, g := range rows {
		item := map[string]any{"id": g.ID, "member": true}
		if !p.Light {
			item["name"] = g.Name
			item["avatar"] = s.picture(g.Avatar)
			item["can_share"] = true
			item["can_notify"] = (contains(reg.Scopes, "messages.documents.send") || contains(reg.Scopes, "messages.notifications.send")) && g.PostingPolicy == store.ConversationPostingPolicyOpen
		}
		items = append(items, item)
	}
	writeJSON(w, 200, map[string]any{"items": items, "next_cursor": next})
}
func (s *Service) DirectoryProjects(w http.ResponseWriter, r *http.Request) {
	req, ok := s.integrationAuth(w, r, "directory.groups.read", true)
	if !ok {
		return
	}
	reg, _ := s.Storage.Registration(req.GetClient().GetID())
	if !contains(reg.ServiceScopes, "directory.projects.check") {
		fail(w, 403, "insufficient_scope")
		return
	}
	p, err := s.parseDirectoryPage(r, req, "projects")
	if err != nil {
		fail(w, 400, "invalid_request")
		return
	}
	db := s.Storage.db(r.Context())
	actor := req.GetSession().GetSubject()
	// Apply the same owner/current linked-group membership rule as project access.
	groups := db.Model(&store.ProjectGroup{}).Select("1").Joins("JOIN conversations gc ON gc.id = project_groups.conversation_id").
		Joins("JOIN conversation_members cm ON cm.conversation_id = gc.id").
		Where("project_groups.project_id = projects.id AND gc.kind = ? AND gc.status = ? AND cm.member_type = ? AND cm.member_id = ? AND cm.left_at IS NULL", store.ConversationKindGroup, store.ConversationStatusActive, store.ConversationMemberTypeUser, actor)
	var rows []store.Project
	if err := pageQuery(db.Model(&store.Project{}).Where("is_personal = ? AND (owner_user_id = ? OR EXISTS (?))", false, actor, groups), "projects.id", "projects.name", p).Find(&rows).Error; err != nil {
		fail(w, 500, "server_error")
		return
	}
	next := ""
	if len(rows) > p.Limit {
		rows = rows[:p.Limit]
		next = s.pageCursor(p, rows[len(rows)-1].ID)
	}
	items := make([]map[string]any, 0, len(rows))
	for _, project := range rows {
		if err := s.rememberCandidate(r.Context(), req, "project", project.ID); err != nil {
			fail(w, 500, "server_error")
			return
		}
		items = append(items, map[string]any{"project_id": project.ID, "name": project.Name})
	}
	writeJSON(w, 200, map[string]any{"projects": items, "next_cursor": next})
}

// resolveParent discloses nothing about sessions outside this client's registry.
func (s *Service) resolveParent(ctx context.Context, client, subject, sid string) (string, time.Time, error) {
	if !validUUID(subject) || len(sid) != 64 {
		return "", time.Time{}, nil
	}
	var row store.OIDCRecord
	err := s.Storage.db(ctx).First(&row, "kind = ? AND key = ? AND client_id = ? AND subject = ? AND active = ?", "parent", auth.HashSessionToken(sid), client, subject, true).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return "", time.Time{}, nil
	}
	if err != nil {
		return "", time.Time{}, err
	}
	_, expiry, err := s.Storage.Parent(ctx, row.ParentID, subject)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) || errors.Is(err, fosite.ErrNotFound) || errors.Is(err, fosite.ErrLoginRequired) {
			return "", time.Time{}, nil
		}
		return "", time.Time{}, err
	}
	if s.SID(client, row.ParentID) != sid {
		return "", time.Time{}, nil
	}
	return row.ParentID, expiry, nil
}

type relationshipCheck struct {
	Subject   string `json:"subject"`
	SID       string `json:"sid"`
	GroupID   string `json:"group_id,omitempty"`
	ProjectID string `json:"project_id,omitempty"`
}

func (s *Service) MembershipsCheck(w http.ResponseWriter, r *http.Request) {
	started := checkStarted(r.Context())
	req, ok := s.integrationAuth(w, r, "directory.memberships.check", false)
	if !ok {
		return
	}
	var body struct {
		Checks []delegationCheckInput `json:"checks"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 32<<10)
	if decodeJSON(r, &body) != nil || len(body.Checks) < 1 || len(body.Checks) > 100 {
		fail(w, 400, "invalid_request")
		return
	}
	sessions := make([]sessionCheck, 0, len(body.Checks))
	for _, item := range body.Checks {
		if !validUUID(item.Subject) || !validUUID(item.GroupID) || len(item.SID) != 64 || item.ProjectID != "" {
			fail(w, 400, "invalid_request")
			return
		}
		sessions = append(sessions, sessionCheck{item.Subject, item.SID})
	}
	delegated, checks, modeErr := checkMode(body.Checks)
	if modeErr != nil {
		fail(w, 400, "invalid_request")
		return
	}
	if delegated {
		s.delegationMemberships(w, r, req.GetClient().GetID(), body.Checks, checks, started)
		return
	}
	client := req.GetClient().GetID()
	active, err := s.checkedSessions(r.Context(), client, sessions, started)
	if err != nil {
		fail(w, 500, "server_error")
		return
	}
	pairs := make([][]string, 0, len(body.Checks))
	type pair struct{ MemberID, ConversationID string }
	seen := map[pair]bool{}
	for i, item := range body.Checks {
		if _, ok := active[sessions[i]]; ok {
			key := pair{item.Subject, item.GroupID}
			if seen[key] {
				continue
			}
			seen[key] = true
			pairs = append(pairs, []string{item.Subject, item.GroupID})
		}
	}
	found := map[pair]bool{}
	if len(pairs) > 0 {
		db := s.Storage.db(r.Context())
		var rows []pair
		err := db.Model(&store.ConversationMember{}).Select("conversation_members.member_id", "conversation_members.conversation_id").
			Joins("JOIN conversations ON conversations.id = conversation_members.conversation_id").
			Where("conversations.kind = ? AND conversations.status = ?", store.ConversationKindGroup, store.ConversationStatusActive).
			Where("member_type = ? AND left_at IS NULL AND (member_id, conversation_id) IN ?", store.ConversationMemberTypeUser, pairs).Find(&rows).Error
		if err != nil {
			fail(w, 500, "server_error")
			return
		}
		for _, row := range rows {
			found[row] = true
		}
	}
	items := make([]map[string]any, 0, len(body.Checks))
	until := started.Add(5 * time.Second)
	allowedCount := 0
	for i, item := range body.Checks {
		expiry, valid := active[sessions[i]]
		member := valid && found[pair{item.Subject, item.GroupID}]
		validUntil := started
		if member {
			allowedCount++
			validUntil = minTime(expiry, until)
		}
		items = append(items, map[string]any{"subject": item.Subject, "sid": item.SID, "group_id": item.GroupID, "member": member, "valid_until": validUntil})
	}
	auditIntegrationCheck(r, w, client, len(body.Checks), allowedCount, started)
	writeJSON(w, 200, map[string]any{"items": items, "valid_until": until})
}

func auditIntegrationCheck(r *http.Request, w http.ResponseWriter, client string, items, allowed int, started time.Time) {
	// One event per batch; never log tokens, sid values, directory content or bodies.
	slog.InfoContext(r.Context(), "integration relationship check", "request_id", w.Header().Get("X-Request-ID"), "client_id", client, "path", r.URL.Path, "items", items, "allowed", allowed, "duration_ms", time.Since(started).Milliseconds())
}
func (s *Service) ProjectRelationshipsCheck(w http.ResponseWriter, r *http.Request) {
	const kind = "project"
	req, ok := s.integrationAuth(w, r, "directory.projects.check", false)
	if !ok {
		return
	}
	var body struct {
		Checks []relationshipCheck `json:"checks"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 32<<10)
	if decodeJSON(r, &body) != nil || len(body.Checks) < 1 || len(body.Checks) > 100 {
		fail(w, 400, "invalid_request")
		return
	}
	for _, check := range body.Checks {
		id := check.ProjectID
		if !validUUID(check.Subject) || !validUUID(id) || len(check.SID) != 64 || check.GroupID != "" {
			fail(w, 400, "invalid_request")
			return
		}
	}
	started := time.Now().UTC()
	until := started.Add(5 * time.Second)
	items := make([]map[string]any, 0, len(body.Checks))
	db := s.Storage.db(r.Context())
	client := req.GetClient().GetID()
	for _, check := range body.Checks {
		id := check.ProjectID
		parent, expiry, err := s.resolveParent(r.Context(), client, check.Subject, check.SID)
		if err != nil {
			fail(w, 500, "server_error")
			return
		}
		member := false
		approved := false
		if parent != "" {
			approved, err = s.candidate(r.Context(), client, check.Subject, parent, kind, id)
			if err != nil {
				fail(w, 500, "server_error")
				return
			}
			if approved {
				var n int64
				if err := s.projectMember(db, check.Subject, id).Count(&n).Error; err != nil {
					fail(w, 500, "server_error")
					return
				}
				member = n > 0
			}
		}
		validUntil := until
		if parent == "" || !approved {
			validUntil = started
		} else if expiry.Before(validUntil) {
			validUntil = expiry
		}
		// A revision is an opaque observation identity, never an ordering guarantee.
		revision := auth.HashSessionToken(fmt.Sprintf("%s:%s:%s:%t:%d", client, check.Subject, id, member, started.UnixNano()))
		items = append(items, map[string]any{"subject": check.Subject, "project_id": id, "active": member, "member": member, "relation_version": revision, "valid_until": validUntil})
	}
	writeJSON(w, 200, map[string]any{"checks": items, "valid_until": until})
}

// Marshal helper keeps caller-controlled body structure out of messages.
func notificationBody(title, target string) json.RawMessage {
	b, _ := json.Marshal(map[string]string{"type": "card", "title": title, "description": "文档通知", "url": target})
	return b
}

// OpenDirect creates the same policy-checked user conversation used by chat.
func (s *Service) OpenDirect(w http.ResponseWriter, r *http.Request, deps IntegrationDependencies) {
	req, ok := s.integrationAuth(w, r, "messages.notifications.send", true)
	if !ok {
		return
	}
	var input struct {
		UserID string `json:"user_id"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	if decodeJSON(r, &input) != nil || !validUUID(input.UserID) || input.UserID == req.GetSession().GetSubject() {
		fail(w, 400, "invalid_request")
		return
	}
	if deps.OpenDirect == nil {
		fail(w, 503, "temporarily_unavailable")
		return
	}
	var id string
	err := s.Storage.db(r.Context()).Transaction(func(tx *gorm.DB) error {
		ctx := context.WithValue(r.Context(), transactionKey{}, tx)
		var err error
		id, err = deps.OpenDirect(ctx, tx, req.GetSession().GetSubject(), input.UserID)
		if err != nil {
			return err
		}
		_, err = s.Authenticate(ctx, bearer(r), "messages.notifications.send", true)
		return err
	})
	if err != nil {
		if messageapp.ErrorCodeOf(err) == messageapp.CodeForbidden {
			fail(w, 403, "target_unavailable")
		} else {
			fail(w, 503, "temporarily_unavailable")
		}
		return
	}
	writeJSON(w, 200, map[string]string{"conversation_id": id})
}
