package clientsync

import (
	"context"
	"errors"
	"time"

	"app/internal/application/message"
	"app/internal/application/project"
	"app/internal/store"
	"gorm.io/gorm"
)

var ErrRange = errors.New("同步序号超出当前会话范围")

// 群详情按需读取，避免把项目列表放进每次会话同步。成员资格和关联关系使用同一快照。
func (s *Service) GroupProjects(ctx context.Context, userID, cid string) ([]project.ConversationProject, error) {
	var result []project.ConversationProject
	err := s.Read(ctx, func(tx *gorm.DB) error {
		ids := []string{cid}
		rows, err := States(tx, userID, Filter{IDs: ids})
		if err != nil || len(rows) != 1 || rows[0].Type != "group" {
			return err
		}
		projects, err := project.NewService(project.Dependencies{DB: tx}).ListForConversations(ctx, ids)
		result = projects[cid]
		return err
	})
	return result, err
}

type StatePage struct {
	Rows    []State
	Latest  map[string]*message.SyncPage
	HasMore bool
}

func (s *Service) Locate(ctx context.Context, userID, cid, mid string) (int64, error) {
	var seq int64
	err := s.Read(ctx, func(tx *gorm.DB) error {
		rows, err := States(tx, userID, Filter{IDs: []string{cid}})
		if err != nil || len(rows) == 0 {
			return err
		}
		seq, err = message.VisibleSequence(tx, cid, mid, rows[0].HistoryVisibleFromSeq, rows[0].LastMessageSeq)
		return err
	})
	return seq, err
}

func (s *Service) StatePage(ctx context.Context, userID string, f Filter, includeLast bool) (StatePage, error) {
	var page StatePage
	if s.Conversations != nil && f.After == "" && len(f.IDs) == 0 {
		if err := s.Conversations.EnsureSyncAssistant(ctx, userID); err != nil {
			return page, err
		}
	}
	err := s.Read(ctx, func(tx *gorm.DB) error {
		rows, err := States(tx, userID, f)
		if err != nil {
			return err
		}
		if len(f.IDs) == 0 && len(rows) > f.Limit {
			page.HasMore = true
			rows = rows[:f.Limit]
		}
		if err := attachAppPermissions(tx, userID, rows); err != nil {
			return err
		}
		if err := AttachVersions(tx, rows); err != nil {
			return err
		}
		page.Rows = rows
		if !includeLast {
			return nil
		}
		windows := make([]message.SyncWindow, 0, len(rows))
		for _, row := range rows {
			windows = append(windows, message.SyncWindow{ID: row.ID, From: row.HistoryVisibleFromSeq, Through: row.LastMessageSeq, Limit: 1})
		}
		page.Latest, err = message.ReadWindows(tx, userID, windows, true)
		return err
	})
	return page, err
}

type Request struct {
	ID      string  `json:"id"`
	After   *int64  `json:"after_seq"`
	Through *int64  `json:"through_seq"`
	Before  *int64  `json:"before_seq"`
	Seqs    []int64 `json:"seqs"`
	Limit   int     `json:"limit"`
}

type Result struct {
	Request       Request
	Deferred      bool
	Unavailable   bool
	Messages      *message.SyncPage
	SourceMessage *message.Message
	Events        []store.ConversationEvent
	More          bool
	Next          int64
}

// Batch hands off each bounded group while still in the same read snapshot.
// The consumer must stage results locally, not write to the network here.
func (s *Service) Batch(ctx context.Context, userID string, requests []Request, events bool, consume func(Result) error) error {
	ids := make([]string, len(requests))
	for i, r := range requests {
		ids[i] = r.ID
	}
	results := make([]Result, len(requests))
	return s.Read(ctx, func(tx *gorm.DB) error {
		rows, err := States(tx, userID, Filter{IDs: ids})
		if err != nil {
			return err
		}
		allowed := make(map[string]State, len(rows))
		for _, row := range rows {
			allowed[row.ID] = row
		}
		windows := make(map[string]message.SyncWindow, len(requests))
		remaining := 500
		if events {
			remaining = 1000
		}
		cutoff := store.EventCutoff(time.Now(), s.RetentionWeeks)
		for i, r := range requests {
			item := &results[i]
			item.Request = r
			row, ok := allowed[r.ID]
			if !ok {
				item.Unavailable = true
				continue
			}
			head := row.LastMessageSeq
			if events {
				head = row.LastEventSeq
			}
			if r.Through == nil && r.After != nil {
				r.Through = &head
				item.Request.Through = &head
			}
			if r.Through != nil && (r.After == nil || *r.Through > head || *r.After > *r.Through) {
				return ErrRange
			}
			if remaining == 0 || len(r.Seqs) > remaining {
				item.Deferred = true
				continue
			}
			limit := min(r.Limit, remaining)
			item.Request.Limit = limit
			if events {
				item.Events = []store.ConversationEvent{}
				err := tx.Where("conversation_id=? AND seq>? AND seq<=? AND message_seq>=? AND created_at>=?", r.ID, *r.After, *r.Through, row.HistoryVisibleFromSeq, cutoff).
					Order("seq ASC").Limit(limit + 1).Find(&item.Events).Error
				if err != nil {
					return err
				}
				item.Next = *r.Through
				if len(item.Events) > limit {
					item.More = true
					item.Events = item.Events[:limit]
					item.Next = item.Events[limit-1].Seq
				}
				remaining -= len(item.Events)
				continue
			}
			if r.Through != nil {
				head = *r.Through
			}
			windows[r.ID] = message.SyncWindow{ID: r.ID, From: row.HistoryVisibleFromSeq, Through: head, After: r.After, Before: r.Before, Seqs: r.Seqs, Limit: limit}
			remaining -= limit
		}
		// Keep one bounded group of bodies live, not all 500 records. A
		// conversation's page stays intact even for historical merged forwards.
		for len(results) > 0 {
			var group []message.SyncWindow
			n, count := 0, 0
			for _, item := range results {
				if w, ok := windows[item.Request.ID]; ok {
					if count > 0 && count+w.Limit > 100 {
						break
					}
					group = append(group, w)
					count += w.Limit
				}
				n++
			}
			pages, err := message.ReadWindows(tx, userID, group, false)
			if err != nil {
				return err
			}
			for _, r := range results[:n] {
				if p := pages[r.Request.ID]; p != nil {
					r.Messages = p
					if allowed[r.Request.ID].Type == store.ConversationKindTopic && r.Request.After == nil && r.Request.Seqs == nil && !p.Page.HasMoreBefore {
						r.SourceMessage, err = message.VisibleTopicSource(tx, r.Request.ID)
						if err != nil {
							return err
						}
					}
					if r.Request.After != nil {
						r.Next = *r.Request.Through
						if p.Page.HasMoreAfter {
							r.Next = p.Page.NewestSeq
						}
					}
				}
				if err := consume(r); err != nil {
					return err
				}
			}
			results = results[n:]
		}
		return nil
	})
}
