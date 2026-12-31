package oidcprovider

import (
	"encoding/json"
	"io"
	"net/http"
	"time"

	"app/internal/application/servicedelegation"
	"app/internal/store"
)

type delegationSessionInput struct {
	Subject string          `json:"subject"`
	SID     string          `json:"sid"`
	TokenID json.RawMessage `json:"token_id,omitempty"`
}
type delegationCheckInput struct {
	Subject   string          `json:"subject"`
	SID       string          `json:"sid"`
	TokenID   json.RawMessage `json:"token_id,omitempty"`
	GroupID   string          `json:"group_id,omitempty"`
	ProjectID string          `json:"project_id,omitempty"`
}

// Returns one mode for the whole batch, preserving omission versus null.
func checkMode(items []delegationCheckInput) (bool, []servicedelegation.Check, error) {
	if len(items) < 1 || len(items) > 100 {
		return false, nil, io.ErrUnexpectedEOF
	}
	delegated := len(items[0].TokenID) > 0
	checks := make([]servicedelegation.Check, 0, len(items))
	for _, v := range items {
		if (len(v.TokenID) > 0) != delegated {
			return false, nil, io.ErrUnexpectedEOF
		}
		if delegated {
			var id string
			if json.Unmarshal(v.TokenID, &id) != nil || id == "" || len(id) > 128 || !validUUID(v.Subject) || len(v.SID) != 64 {
				return false, nil, io.ErrUnexpectedEOF
			}
			checks = append(checks, servicedelegation.Check{Subject: v.Subject, SID: v.SID, TokenID: id})
		}
	}
	return delegated, checks, nil
}
func (s *Service) delegationSessions(w http.ResponseWriter, r *http.Request, client string, checks []servicedelegation.Check, started time.Time) {
	target, ok := s.Storage.Registration(client)
	if !ok {
		fail(w, 401, "invalid_token")
		return
	}
	results, err := s.delegation(r.Context()).Check(r.Context(), target, checks, started)
	if err != nil {
		fail(w, 500, "server_error")
		return
	}
	until := started.Add(5 * time.Second)
	for _, v := range results {
		if v.Active {
			until = minTime(until, v.ValidUntil)
		}
	}
	writeJSON(w, 200, map[string]any{"sessions": results, "valid_until": until})
}
func (s *Service) delegationMemberships(w http.ResponseWriter, r *http.Request, client string, input []delegationCheckInput, checks []servicedelegation.Check, started time.Time) {
	target, ok := s.Storage.Registration(client)
	if !ok {
		fail(w, 401, "invalid_token")
		return
	}
	results, err := s.delegation(r.Context()).Check(r.Context(), target, checks, started)
	if err != nil {
		fail(w, 500, "server_error")
		return
	}
	type pair struct{ MemberID, ConversationID string }
	pairs := [][]string{}
	for i, v := range results {
		if v.Active && v.MembershipContext {
			pairs = append(pairs, []string{v.Subject, input[i].GroupID})
		}
	}
	found := map[pair]bool{}
	if len(pairs) > 0 {
		var rows []pair
		err = s.Storage.db(r.Context()).Model(&store.ConversationMember{}).Select("conversation_members.member_id", "conversation_members.conversation_id").Joins("JOIN conversations ON conversations.id = conversation_members.conversation_id").Where("conversations.kind = ? AND conversations.status = ?", store.ConversationKindGroup, store.ConversationStatusActive).Where("member_type = ? AND left_at IS NULL AND (member_id, conversation_id) IN ?", store.ConversationMemberTypeUser, pairs).Find(&rows).Error
		if err != nil {
			fail(w, 500, "server_error")
			return
		}
		for _, v := range rows {
			found[v] = true
		}
	}
	items := []map[string]any{}
	until := started.Add(5 * time.Second)
	for i, v := range results {
		member := v.Active && v.MembershipContext && found[pair{v.Subject, input[i].GroupID}]
		validUntil := started
		if member {
			validUntil = v.ValidUntil
			until = minTime(until, validUntil)
		}
		items = append(items, map[string]any{"subject": v.Subject, "sid": v.SID, "token_id": v.TokenID, "group_id": input[i].GroupID, "member": member, "valid_until": validUntil})
	}
	writeJSON(w, 200, map[string]any{"items": items, "valid_until": until})
}
