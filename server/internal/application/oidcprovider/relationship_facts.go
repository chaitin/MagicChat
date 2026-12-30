package oidcprovider

import (
	"app/internal/application/directmessagepolicy"
	"app/internal/application/rtcaccess"
	"app/internal/store"
	"context"
	"errors"
	"net/http"
	"time"

	"gorm.io/gorm"
)

// The resource service owns grants; this endpoint returns only current account facts.
type RelationshipRequest struct {
	RequestID       string   `json:"request_id,omitempty"`
	Subject         string   `json:"subject"`
	SID             string   `json:"sid"`
	Operation       string   `json:"operation"`
	ConversationID  string   `json:"conversation_id,omitempty"`
	ConversationIDs []string `json:"conversation_ids,omitempty"`
	SenderID        string   `json:"sender_id,omitempty"`
	RecipientID     string   `json:"recipient_id,omitempty"`
}
type RelationshipProfile struct {
	UserID string `json:"user_id"`
	Name   string `json:"name"`
	Avatar string `json:"avatar"`
}
type RelationshipConversation struct {
	ID   string `json:"id"`
	Kind string `json:"kind"`
	Role string `json:"role"`
}
type RelationshipFacts struct {
	RequestID       string                              `json:"request_id,omitempty"`
	Subject         string                              `json:"subject"`
	SID             string                              `json:"sid"`
	Operation       string                              `json:"operation"`
	Allowed         bool                                `json:"allowed"`
	Friends         bool                                `json:"friends"`
	ValidUntil      time.Time                           `json:"valid_until"`
	Version         string                              `json:"version"`
	User            *RelationshipProfile                `json:"user,omitempty"`
	Conversation    *RelationshipConversation           `json:"conversation,omitempty"`
	Conversations   map[string]RelationshipConversation `json:"conversations,omitempty"`
	ConversationIDs []string                            `json:"conversation_ids,omitempty"`
	MemberIDs       []string                            `json:"member_ids,omitempty"`
	Members         map[string][]RelationshipProfile    `json:"members,omitempty"`
}

func (s *Service) RelationshipsCheck(w http.ResponseWriter, r *http.Request) {
	started := time.Now().UTC()
	req, ok := s.integrationAuth(w, r, "directory.relationships.check", false)
	if !ok {
		return
	}
	var body struct {
		Checks []RelationshipRequest `json:"checks"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	if decodeJSON(r, &body) != nil || len(body.Checks) < 1 || len(body.Checks) > 100 {
		fail(w, 400, "invalid_request")
		return
	}
	sessions := make([]sessionCheck, len(body.Checks))
	operations := map[string]bool{"profile": true, "member": true, "member_ids": true, "direct": true, "ring": true, "roles": true, "members": true, "visible_conversations": true, "conversation_active": true}
	total := 0
	for i, c := range body.Checks {
		total += len(c.ConversationIDs)
		if !validUUID(c.Subject) || len(c.SID) != 64 || !operations[c.Operation] || len(c.ConversationIDs) > 100 || total > 100 || (c.ConversationID != "" && !validUUID(c.ConversationID)) || (c.RecipientID != "" && !validUUID(c.RecipientID)) || (c.SenderID != "" && !validUUID(c.SenderID)) {
			fail(w, 400, "invalid_request")
			return
		}
		for _, id := range c.ConversationIDs {
			if !validUUID(id) {
				fail(w, 400, "invalid_request")
				return
			}
		}
		sessions[i] = sessionCheck{c.Subject, c.SID}
	}
	active, err := s.checkedSessions(r.Context(), req.GetClient().GetID(), sessions, started)
	if err != nil {
		fail(w, 503, "temporarily_unavailable")
		return
	}
	results := make([]RelationshipFacts, 0, len(body.Checks))
	for i, c := range body.Checks {
		result := RelationshipFacts{RequestID: c.RequestID, Subject: c.Subject, SID: c.SID, Operation: c.Operation, ValidUntil: started.Add(5 * time.Second), Version: started.Format(time.RFC3339Nano)}
		if expiry, ok := active[sessions[i]]; ok {
			result.ValidUntil = minTime(expiry, result.ValidUntil)
			result, err = s.relationshipFacts(r.Context(), c, result)
			if err != nil {
				var denied *rtcaccess.Error
				if errors.As(err, &denied) && denied.Status < 500 || errors.Is(err, gorm.ErrRecordNotFound) || errors.Is(err, directmessagepolicy.ErrRecipientUnavailable) {
					result.Allowed = false
				} else {
					fail(w, 503, "temporarily_unavailable")
					return
				}
			}
		}
		results = append(results, result)
	}
	writeJSON(w, 200, map[string]any{"items": results, "valid_until": started.Add(5 * time.Second)})
}
func (s *Service) relationshipFacts(ctx context.Context, c RelationshipRequest, out RelationshipFacts) (RelationshipFacts, error) {
	db := s.Storage.db(ctx)
	policy := rtcaccess.NewChatPolicy(directmessagepolicy.New())
	member := func(id, user string) (RelationshipConversation, error) {
		own, role, err := policy.Member(db, id, c.Subject)
		if err != nil {
			return RelationshipConversation{}, err
		}
		if user != "" && user != c.Subject {
			_, role, err = policy.Member(db, id, user)
			if err != nil {
				return RelationshipConversation{}, err
			}
		}
		return RelationshipConversation{own.ID, own.Kind, role.Role}, nil
	}
	switch c.Operation {
	case "profile":
		var u store.User
		if err := db.First(&u, "id=? AND status='active'", c.Subject).Error; err != nil {
			return out, err
		}
		name := u.Nickname
		if name == "" {
			name = u.Name
		}
		out.User = &RelationshipProfile{u.ID, name, s.picture(u.Avatar)}
		out.Allowed = true
	case "member", "member_ids", "conversation_active":
		row, err := member(c.ConversationID, c.RecipientID)
		if err != nil {
			return out, err
		}
		out.Conversation = &row
		out.Allowed = true
		if c.Operation == "member_ids" {
			out.MemberIDs, err = policy.MemberIDs(db, c.ConversationID)
			if len(out.MemberIDs) > 10000 {
				return out, errors.New("group membership limit exceeded")
			}
			return out, err
		}
	case "direct", "ring":
		if c.RecipientID == "" {
			return out, gorm.ErrRecordNotFound
		}
		sender := c.SenderID
		if sender == "" {
			sender = c.Subject
		}
		if sender != c.Subject && c.RecipientID != c.Subject {
			return out, gorm.ErrRecordNotFound
		}
		if err := policy.RequireDirect(db, sender, c.RecipientID); err != nil {
			return out, err
		}
		friends, err := policy.Friends(db, sender, c.RecipientID)
		out.Friends = friends
		out.Allowed = err == nil
		return out, err
	case "roles", "members":
		out.Conversations = map[string]RelationshipConversation{}
		out.Members = map[string][]RelationshipProfile{}
		for _, id := range c.ConversationIDs {
			row, err := member(id, c.Subject)
			if errors.Is(err, gorm.ErrRecordNotFound) {
				continue
			}
			if err != nil {
				var denied *rtcaccess.Error
				if errors.As(err, &denied) && denied.Status < 500 {
					continue
				}
				return out, err
			}
			out.Conversations[id] = row
			if c.Operation == "members" {
				var profiles []RelationshipProfile
				if err := db.Table("conversation_members m").Select("u.id AS user_id,CASE WHEN u.nickname<>'' THEN u.nickname ELSE u.name END AS name,u.avatar").Joins("JOIN users u ON u.id=m.member_id AND u.status='active'").Where("m.conversation_id=? AND m.member_type='user' AND m.left_at IS NULL", id).Limit(10001).Scan(&profiles).Error; err != nil {
					return out, err
				}
				if len(profiles) > 10000 {
					return out, errors.New("group profile limit exceeded")
				}
				for i := range profiles {
					profiles[i].Avatar = s.picture(profiles[i].Avatar)
				}
				out.Members[id] = profiles
			}
		}
		out.Allowed = true
	case "visible_conversations":
		q := db.Table("conversation_members m").Joins("JOIN conversations ON conversations.id=m.conversation_id AND conversations.status='active'").Where("m.member_type='user' AND m.member_id=? AND m.left_at IS NULL", c.Subject)
		if err := q.Where("conversations.kind IN ?", []string{"direct", "group"}).Limit(10001).Pluck("m.conversation_id", &out.ConversationIDs).Error; err != nil {
			return out, err
		}
		if len(out.ConversationIDs) > 10000 {
			return out, errors.New("too many memberships")
		}
		out.Allowed = true
	}
	return out, nil
}
