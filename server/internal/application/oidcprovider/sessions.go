package oidcprovider

import (
	"context"
	"net/http"
	"slices"
	"time"

	"app/internal/auth"
	"app/internal/store"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type sessionCheck struct {
	Subject string `json:"subject"`
	SID     string `json:"sid"`
}

// Read registrations and their root sessions in two queries per batch. The
// registered parent is already normalized to the root by RegisterParent.
func (s *Service) checkedSessions(ctx context.Context, client string, checks []sessionCheck, now time.Time) (map[sessionCheck]time.Time, error) {
	valid := make(map[sessionCheck]time.Time, len(checks))
	keys := make([]string, 0, len(checks))
	for _, check := range checks {
		if validUUID(check.Subject) && len(check.SID) == 64 {
			keys = append(keys, auth.HashSessionToken(check.SID))
		}
	}
	if len(keys) == 0 {
		return valid, nil
	}
	slices.Sort(keys)
	keys = slices.Compact(keys)
	db := s.Storage.db(ctx)
	var registered []store.OIDCRecord
	if err := parentRegistrationQuery(db, client, keys).Find(&registered).Error; err != nil {
		return nil, err
	}
	parents := make([]string, 0, len(registered))
	byKey := make(map[string]store.OIDCRecord, len(registered))
	for _, row := range registered {
		if validUUID(row.ParentID) {
			parents = append(parents, row.ParentID)
			byKey[row.Key] = row
		}
	}
	if len(parents) == 0 {
		return valid, nil
	}
	slices.Sort(parents)
	parents = slices.Compact(parents)
	var sessions []store.UserSession
	if err := db.Model(&store.UserSession{}).Select("user_sessions.id", "user_sessions.user_id", "user_sessions.expires_at", "user_sessions.refresh_token_hash", "user_sessions.refresh_expires_at", "user_sessions.refresh_absolute_expires_at").
		Joins("JOIN users ON users.id = user_sessions.user_id AND users.status = ?", store.UserStatusActive).
		Where("user_sessions.id IN ? AND user_sessions.parent_session_id IS NULL", parents).Find(&sessions).Error; err != nil {
		return nil, err
	}
	byID := make(map[string]store.UserSession, len(sessions))
	for _, parent := range sessions {
		byID[parent.ID] = parent
	}
	for _, check := range checks {
		row, ok := byKey[auth.HashSessionToken(check.SID)]
		if !ok || row.Subject != check.Subject || s.SID(client, row.ParentID) != check.SID {
			continue
		}
		parent, ok := byID[row.ParentID]
		if !ok || parent.UserID != check.Subject {
			continue
		}
		expiry := parent.ExpiresAt
		if parent.RefreshTokenHash != nil {
			if parent.RefreshExpiresAt == nil || parent.RefreshAbsoluteExpiresAt == nil {
				continue
			}
			expiry = minTime(*parent.RefreshExpiresAt, *parent.RefreshAbsoluteExpiresAt)
		}
		if expiry.After(now) {
			valid[check] = expiry.UTC()
		}
	}
	return valid, nil
}

func parentRegistrationQuery(db *gorm.DB, client string, keys []string) *gorm.DB {
	q := db.Model(&store.OIDCRecord{}).Select("oidc_records.key", "oidc_records.subject", "oidc_records.parent_id").Where("kind = ? AND client_id = ? AND active = ?", "parent", client, true)
	if db.Dialector.Name() == "postgres" {
		// A relation of requested keys permits a hash/index join even with a
		// prepared generic plan and fresh, unanalyzed bulk registrations. A long
		// parameterized IN list can otherwise be evaluated for every client row.
		array := clause.Expr{SQL: "ARRAY[?]::text[]", Vars: []any{keys}, WithoutParentheses: true}
		return q.Joins("JOIN unnest(?) AS requested(key) ON requested.key = oidc_records.key", array)
	}
	return q.Where("oidc_records.key IN ?", keys)
}

func minTime(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}

func (s *Service) SessionsCheck(w http.ResponseWriter, r *http.Request) {
	started := checkStarted(r.Context())
	req, ok := s.integrationAuth(w, r, "identity.sessions.check", false)
	if !ok {
		return
	}
	var body struct {
		Sessions []delegationSessionInput `json:"sessions"`
	}
	if decodeJSON(r, &body) != nil || len(body.Sessions) < 1 || len(body.Sessions) > 100 {
		fail(w, 400, "invalid_request")
		return
	}
	input := make([]delegationCheckInput, 0, len(body.Sessions))
	for _, v := range body.Sessions {
		input = append(input, delegationCheckInput{Subject: v.Subject, SID: v.SID, TokenID: v.TokenID})
	}
	delegated, checks, err := checkMode(input)
	if err != nil {
		fail(w, 400, "invalid_request")
		return
	}

	if delegated {
		s.delegationSessions(w, r, req.GetClient().GetID(), checks, started)
		return
	}
	legacy := make([]sessionCheck, 0, len(body.Sessions))
	for _, v := range body.Sessions {
		legacy = append(legacy, sessionCheck{v.Subject, v.SID})
	}
	active, err := s.checkedSessions(r.Context(), req.GetClient().GetID(), legacy, started)
	if err != nil {
		fail(w, 500, "server_error")
		return
	}
	until := started.Add(5 * time.Second)
	result := make([]map[string]any, 0, len(body.Sessions))
	allowedCount := 0
	for _, item := range body.Sessions {
		expiry, ok := active[sessionCheck{item.Subject, item.SID}]
		if !ok {
			expiry = started
		}
		if ok {
			allowedCount++
		}
		result = append(result, map[string]any{"subject": item.Subject, "sid": item.SID, "active": ok, "account_active": ok, "parent_active": ok, "client_approved": true, "parent_valid_until": expiry, "valid_until": minTime(until, expiry)})
	}
	auditIntegrationCheck(r, w, req.GetClient().GetID(), len(body.Sessions), allowedCount, started)
	writeJSON(w, 200, map[string]any{"sessions": result, "valid_until": until})
}
