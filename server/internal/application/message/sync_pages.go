package message

import (
	"fmt"
	"strings"
	"time"

	"app/internal/store"
	"gorm.io/gorm"
)

// SyncWindow always carries the authorized range for one conversation. A zero
// latest position means there are no real messages, not an unrestricted query.
type SyncWindow struct {
	ID            string
	From, Through int64
	After, Before *int64
	Seqs          []int64
	Limit         int
}
type SyncPage struct {
	Messages []Message
	Page     Page
}

// VisibleSequence 只解析已授权会话的在线记录，分区与普通存储使用相同历史边界。
func VisibleSequence(tx *gorm.DB, cid, mid string, floor, head int64) (int64, error) {
	model := any(&store.Message{})
	if store.MessagePartitioningEnabled(tx) {
		model = &store.MessageRegistry{}
	}
	var value int64
	err := applyOnlineStoredMessageWindow(tx.Model(model)).Select("seq").Where("conversation_id=? AND id=? AND seq BETWEEN ? AND ? AND deleted_at IS NULL", cid, mid, floor, head).Scan(&value).Error
	return value, err
}

// VisibleTopicSource is called only for a topic authorized in the same
// snapshot. Do not expose the saved source body after deletion or revocation.
func VisibleTopicSource(tx *gorm.DB, id string) (*Message, error) {
	model := any(&store.Message{})
	if store.MessagePartitioningEnabled(tx) {
		model = &store.MessageRegistry{}
	}
	var ref store.ConversationTopic
	if err := tx.Where("conversation_id=?", id).Take(&ref).Error; err != nil {
		return nil, err
	}
	var count int64
	err := applyOnlineStoredMessageWindow(tx.Model(model)).Where("conversation_id=? AND id=? AND deleted_at IS NULL AND revoked_at IS NULL", ref.ParentConversationID, ref.SourceMessageID).Count(&count).Error
	if err != nil || count == 0 {
		return nil, err
	}
	return &Message{ID: ref.SourceMessageID, ConversationID: ref.ParentConversationID,
		Seq: ref.SourceMessageSeq, Sender: Identity{ID: dereferenceMessageString(ref.SourceSenderID), Name: ref.SourceSenderName, Type: ref.SourceSenderType},
		CreatedAt: ref.SourceMessageCreatedAt, Body: ref.SourceMessageBody, Summary: ref.SourceMessageSummary, Choice: emptyChoiceState(ref.SourceMessageBody)}, nil
}

// ReadWindows batches bounded index probes before loading any message bodies.
// Each subquery can stop at its own limit even for an extremely active group.
func ReadWindows(tx *gorm.DB, userID string, windows []SyncWindow, preview bool) (map[string]*SyncPage, error) {
	pages := make(map[string]*SyncPage, len(windows))
	scopes := make(map[string]int64, len(windows))
	var bodyIDs, conversationIDs []string
	for _, w := range windows {
		scopes[w.ID] = w.From
		conversationIDs = append(conversationIDs, w.ID)
		pages[w.ID] = &SyncPage{Page: Page{Limit: w.Limit}}
	}
	// Bound the size of a compound statement (including SQLite's test limits).
	for start := 0; start < len(windows); start += 64 {
		var queries []string
		var args []any
		for _, w := range windows[start:min(start+64, len(windows))] {
			if w.Through < w.From {
				continue
			}
			model := any(&store.Message{})
			if store.MessagePartitioningEnabled(tx) {
				model = &store.MessageRegistry{}
			}
			q := applyOnlineStoredMessageWindow(tx.Model(model)).Select("id,conversation_id,seq").Where("conversation_id=? AND seq>=? AND seq<=? AND deleted_at IS NULL", w.ID, w.From, w.Through)
			if w.After != nil {
				q = q.Where("seq > ?", *w.After).Order("seq ASC")
			} else {
				q = q.Order("seq DESC")
			}
			if w.Before != nil {
				q = q.Where("seq < ?", *w.Before)
			}
			if len(w.Seqs) > 0 {
				q = q.Where("seq IN ?", w.Seqs)
			}
			n := w.Limit
			if !preview {
				n++
			}
			queries = append(queries, "SELECT * FROM (?) AS part")
			args = append(args, q.Limit(n))
		}
		if len(queries) == 0 {
			continue
		}
		var found []struct {
			ID, ConversationID string
			Seq                int64
		}
		if err := tx.Raw(strings.Join(queries, " UNION ALL "), args...).Scan(&found).Error; err != nil {
			return nil, err
		}
		for _, x := range found {
			bodyIDs = append(bodyIDs, x.ID)
		}
	}
	if len(bodyIDs) == 0 {
		return pages, nil
	}
	var rows []store.Message
	now := time.Now().UTC()
	if err := tx.Where("conversation_id IN ? AND id IN ? AND created_at >= ? AND created_at < ? AND deleted_at IS NULL", conversationIDs, bodyIDs, store.MessageOnlineCutoff(now), store.MessageOnlineEnd(now)).Order("seq ASC").Find(&rows).Error; err != nil {
		return nil, err
	}
	if len(rows) != len(bodyIDs) {
		return nil, fmt.Errorf("message index returned %d ids but found %d rows", len(bodyIDs), len(rows))
	}
	values, err := messagesForScopes(tx, rows, func(id string) int64 { return scopes[id] }, userID)
	if err != nil {
		return nil, err
	}
	if err := attachMessageTopics(tx, values); err != nil {
		return nil, err
	}
	if err := attachMessageReactions(tx, values, userID); err != nil {
		return nil, err
	}
	if err := attachMessageChoices(tx, values, userID); err != nil {
		return nil, err
	}
	for _, v := range values {
		p := pages[v.ConversationID]
		p.Messages = append(p.Messages, v)
	}
	if preview {
		return pages, nil
	}
	for _, w := range windows {
		p := pages[w.ID]
		if len(p.Messages) == 0 {
			continue
		}
		if len(p.Messages) > w.Limit {
			if w.After != nil {
				p.Messages = p.Messages[:w.Limit]
				p.Page.HasMoreAfter = true
			} else {
				p.Messages = p.Messages[1:]
				p.Page.HasMoreBefore = true
			}
		}
		p.Page.OldestSeq, p.Page.NewestSeq = p.Messages[0].Seq, p.Messages[len(p.Messages)-1].Seq
		if w.After != nil && *w.After >= w.From {
			p.Page.HasMoreBefore, err = visibleMessageExists(tx, w.ID, w.From, "seq < ?", p.Page.OldestSeq)
		}
		if w.Before != nil {
			p.Page.HasMoreAfter, err = visibleMessageExists(tx, w.ID, w.From, "seq > ? AND seq <= ?", p.Page.NewestSeq, w.Through)
		}
		if err != nil {
			return nil, err
		}
	}
	return pages, nil
}
