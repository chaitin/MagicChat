package clientsync

import (
	"context"
	"database/sql"
	"time"

	appapp "app/internal/application/app"
	"app/internal/application/conversation"
	"app/internal/application/entitysync"
	"app/internal/store"
	"gorm.io/gorm"
)

type Service struct {
	DB             *gorm.DB
	Conversations  *conversation.Service
	RetentionWeeks int32
}

// A read view lasts for one HTTP request, never for a series of pages.
func (s *Service) Read(ctx context.Context, fn func(*gorm.DB) error) error {
	return s.DB.WithContext(ctx).Transaction(fn, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelRepeatableRead})
}

type State struct {
	MyChoiceVersion       int64              `json:"my_choice_version"`
	ID                    string             `json:"id"`
	Type                  string             `json:"type"`
	Entity                *entitysync.Entity `gorm:"-" json:"entity,omitempty"`
	Version               *int64             `gorm:"-" json:"version,omitempty"`
	LastMessageSeq        int64              `json:"last_message_seq"`
	LastMessageAt         *time.Time         `json:"last_message_at"`
	LastEventSeq          int64              `json:"last_event_seq"`
	LastReadSeq           *int64             `json:"last_read_seq,omitempty"`
	LastMentionedSeq      *int64             `json:"last_mentioned_seq,omitempty"`
	LastChoiceSeq         *int64             `json:"last_choice_seq,omitempty"`
	HistoryVisibleFromSeq int64              `json:"history_visible_from_seq"`
	Pinned                bool               `json:"pinned"`
	Muted                 bool               `json:"muted"`
	Hidden                bool               `json:"hidden"`
	ParentConversationID  string             `json:"parent_conversation_id,omitempty"`
	SourceMessageID       string             `json:"source_message_id,omitempty"`
	SourceMessageSeq      int64              `json:"source_message_seq,omitempty"`
	Archived              *bool              `json:"archived,omitempty"`
	Participating         *bool              `json:"participating,omitempty"`
	EntityID              string             `json:"-"`
	CreatedAt             time.Time          `json:"created_at"`
	IsBuiltinAssistant    bool               `json:"is_builtin_assistant"`
	CanSend               bool               `json:"can_send"`
	CanModerate           bool               `json:"can_moderate_messages"`
	TopicName             string             `json:"topic_name,omitempty"`
	AppScopeID            string             `json:"-"`
	EffectiveKind         string             `json:"-"`
}

type Filter struct {
	IDs    []string
	After  string
	Cutoff time.Time
	Limit  int
}

// State reads only the authenticated member's row. Topic visibility depends on
// the source's parent sequence, not the topic's own sequence space.
func States(tx *gorm.DB, userID string, f Filter) ([]State, error) {
	q := tx.Table("conversations AS c").
		Joins("LEFT JOIN conversation_topics t ON c.kind = 'topic' AND t.conversation_id = c.id").
		Joins("LEFT JOIN conversations p ON p.id=t.parent_conversation_id").
		Joins("JOIN conversation_members m ON m.conversation_id=COALESCE(t.parent_conversation_id,c.id) AND m.member_type='user' AND m.member_id=? AND m.left_at IS NULL", userID).
		Joins("LEFT JOIN conversation_topic_participants tp ON tp.conversation_id=t.conversation_id AND tp.participant_type='user' AND tp.participant_id=m.member_id").
		Joins("LEFT JOIN message_ui_choice_versions ucv ON ucv.conversation_id=c.id AND ucv.user_id=m.member_id").
		Joins("LEFT JOIN conversation_user_preferences pref ON pref.conversation_id=c.id AND pref.user_id=m.member_id").
		Where("c.status='active' AND (c.kind <> 'topic' OR (p.status='active' AND t.source_message_seq >= CASE WHEN m.history_visible_from_seq < 1 THEN 1 ELSE m.history_visible_from_seq END))")
	if len(f.IDs) > 0 {
		q = q.Where("c.id IN ?", f.IDs)
	} else {
		q = q.Where("c.kind <> 'topic' OR (tp.participant_id IS NOT NULL AND t.archived_at IS NULL AND (COALESCE(c.last_message_at,c.created_at) >= ? OR c.last_message_seq > tp.last_read_seq))", f.Cutoff)
		if f.After != "" {
			q = q.Where("c.id > ?", f.After)
		}
		q = q.Limit(f.Limit + 1)
	}
	assistant := conversation.BuiltinAssistantConversationID(userID)
	q = q.Where("c.id <> ? OR EXISTS (SELECT 1 FROM app_conversations a JOIN apps ap ON ap.id=a.app_id WHERE a.conversation_id=c.id AND ap.enabled AND ap.deleted_at IS NULL)", assistant)
	var rows []State
	err := q.Select(`c.id,COALESCE(ucv.version,0) AS my_choice_version,c.kind AS type,c.last_message_seq,c.last_event_seq,c.last_message_at,c.created_at,
        CASE WHEN c.kind='topic' THEN c.name ELSE '' END AS topic_name,
        COALESCE(p.kind,c.kind) AS effective_kind,
        (c.posting_policy='open' AND (p.id IS NULL OR p.posting_policy='open') AND t.archived_at IS NULL) AS can_send,
        (COALESCE(p.kind,c.kind)='group' AND m.role IN ('owner','admin')) AS can_moderate,
        CASE WHEN COALESCE(p.kind,c.kind)='app' THEN (SELECT a.app_id FROM app_conversations a WHERE a.conversation_id=COALESCE(p.id,c.id) AND a.user_id=m.member_id LIMIT 1) END AS app_scope_id,
        CASE WHEN c.kind='topic' THEN tp.last_read_seq ELSE m.last_read_seq END AS last_read_seq,
        CASE WHEN c.kind='topic' THEN tp.last_mentioned_seq ELSE m.last_mentioned_seq END AS last_mentioned_seq,
        CASE WHEN c.kind='topic' THEN tp.last_choice_seq ELSE m.last_choice_seq END AS last_choice_seq,
        CASE WHEN c.kind='topic' THEN COALESCE(tp.history_visible_from_seq,1) ELSE m.history_visible_from_seq END AS history_visible_from_seq,
        COALESCE(pref.pinned,false) AS pinned, COALESCE(pref.notification_muted,false) AS muted,
        (pref.hidden_through_seq IS NOT NULL AND c.last_message_seq<=pref.hidden_through_seq) AS hidden,
        t.parent_conversation_id,t.source_message_id,t.source_message_seq,
        CASE WHEN t.conversation_id IS NOT NULL THEN t.archived_at IS NOT NULL END AS archived,
        CASE WHEN t.conversation_id IS NOT NULL THEN tp.participant_id IS NOT NULL END AS participating,
        CASE WHEN c.kind='group' THEN c.id
          WHEN c.kind='direct' THEN (SELECT other.member_id FROM conversation_members other WHERE other.conversation_id=c.id AND other.member_type='user' AND other.member_id<>m.member_id AND other.left_at IS NULL LIMIT 1)
          WHEN c.kind='app' THEN (SELECT ac.app_id FROM app_conversations ac WHERE ac.conversation_id=c.id AND ac.user_id=m.member_id LIMIT 1) END AS entity_id`).
		Order("c.id ASC").Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	for i := range rows {
		r := &rows[i]
		if r.HistoryVisibleFromSeq < 1 {
			r.HistoryVisibleFromSeq = 1
		}
		if r.Type == store.ConversationKindTopic {
			r.Pinned = false
			continue
		}
		if r.ID == assistant {
			r.Pinned = true
			r.IsBuiltinAssistant = true
		}
		kind := r.Type
		if kind == store.ConversationKindDirect {
			kind = "user"
		}
		if r.EntityID != "" {
			r.Entity = &entitysync.Entity{Type: kind, ID: r.EntityID}
		}
	}
	return rows, nil
}

// 只在返回状态页时批量复核应用访问范围；发送事务仍负责最终授权。
func attachAppPermissions(tx *gorm.DB, userID string, rows []State) error {
	ids := make([]string, 0)
	for _, r := range rows {
		if r.EffectiveKind == store.ConversationKindApp && r.AppScopeID != "" {
			ids = append(ids, r.AppScopeID)
		}
	}
	allowed := make(map[string]bool)
	if len(ids) > 0 {
		var visible []string
		if err := appapp.ApplyConversationUserAccessScope(tx.Model(&store.App{}), userID).Where("apps.id IN ?", ids).Pluck("apps.id", &visible).Error; err != nil {
			return err
		}
		for _, id := range visible {
			allowed[id] = true
		}
	}
	for i := range rows {
		r := &rows[i]
		if r.EffectiveKind == store.ConversationKindApp {
			r.CanSend = r.CanSend && allowed[r.AppScopeID]
		}
	}
	return nil
}

func AttachVersions(tx *gorm.DB, rows []State) error {
	ids := make([]string, 0, len(rows))
	for _, r := range rows {
		if r.Entity != nil {
			ids = append(ids, r.Entity.ID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	versions, err := entitysync.Revisions(tx, ids)
	if err != nil {
		return err
	}
	for i, r := range rows {
		if r.Entity != nil {
			version := versions[r.Entity.Key()]
			rows[i].Version = &version
		}
	}
	return nil
}
