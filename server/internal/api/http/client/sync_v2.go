package client

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"app/internal/application/clientsync"
	"app/internal/application/entitysync"
	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
)

const maxSyncBytes = 8 << 20
const maxSyncBody = 128 << 10

type SyncAPI struct {
	service  *clientsync.Service
	entities *entitysync.Service
	key      []byte
}

func RegisterSyncRoutes(group *echo.Group, service *clientsync.Service, entities *entitysync.Service, secret string) {
	derive := hmac.New(sha256.New, []byte(secret))
	derive.Write([]byte("sync/state/v2"))
	a := SyncAPI{service, entities, derive.Sum(nil)}
	group.GET("/sync/state", a.state)
	group.GET("/sync/contacts", a.contacts)
	group.GET("/sync/groups/:id/projects", a.groupProjects)
	group.POST("/sync/messages", a.batch(false))
	group.POST("/sync/locate", a.locate)
	group.POST("/sync/events", a.batch(true))
	group.POST("/resolve/users", resolveHandler(500, a.resolveUsers))
	group.POST("/resolve/groups", resolveHandler(30, a.resolveGroups))
	group.POST("/resolve/apps", resolveHandler(100, a.resolveApps))
}

func (a SyncAPI) groupProjects(c echo.Context) error {
	account, ok := CurrentAccount(c)
	if !ok {
		return writeFailure(c, 401, "unauthorized", "请先登录")
	}
	ids := []string{c.Param("id")}
	if !validateIDs(ids) || len(c.QueryParams()) != 0 {
		return invalidSync(c)
	}
	rows, err := a.service.GroupProjects(c.Request().Context(), account.ID, ids[0])
	if err != nil {
		return syncFailure(c, err)
	}
	if rows == nil {
		return writeFailure(c, 404, "conversation_unavailable", "群聊不可用")
	}
	items := make([]map[string]string, 0, len(rows))
	for _, row := range rows {
		items = append(items, map[string]string{"id": row.ID, "name": row.Name, "avatar": row.Avatar, "description": row.Description})
	}
	c.Response().Header().Set("Cache-Control", "private, no-store")
	return writeSuccess(c, 200, map[string]any{"projects": items})
}

func (a SyncAPI) contacts(c echo.Context) error {
	account, ok := CurrentAccount(c)
	if !ok {
		return writeFailure(c, 401, "unauthorized", "请先登录")
	}
	if len(c.QueryParams()) != 0 {
		return invalidSync(c)
	}
	result, err := a.service.Contacts(c.Request().Context(), account.ID)
	if err != nil {
		return syncFailure(c, err)
	}
	c.Response().Header().Set("Cache-Control", "private, no-store")
	return writeSuccess(c, 200, result)
}

func (a SyncAPI) locate(c echo.Context) error {
	account, ok := CurrentAccount(c)
	if !ok {
		return writeFailure(c, 401, "unauthorized", "请先登录")
	}
	var input struct {
		ConversationID string `json:"conversation_id"`
		MessageID      string `json:"message_id"`
	}
	if !decodeSync(c, &input) {
		return invalidSync(c)
	}
	ids := []string{input.ConversationID, input.MessageID}
	if !validateIDs(ids[:1]) || !validateIDs(ids[1:]) {
		return invalidSync(c)
	}
	seq, err := a.service.Locate(c.Request().Context(), account.ID, ids[0], ids[1])
	if err != nil {
		return syncFailure(c, err)
	}
	if seq == 0 {
		return writeFailure(c, http.StatusNotFound, "message_unavailable", "消息不可用")
	}
	return writeSuccess(c, http.StatusOK, map[string]any{"conversation_id": ids[0], "message_id": ids[1], "seq": seq})
}

func invalidSync(c echo.Context) error {
	return writeFailure(c, 400, "invalid_request", "同步参数或游标不正确")
}
func syncFailure(c echo.Context, err error) error {
	if errors.Is(err, clientsync.ErrRange) {
		return invalidSync(c)
	}
	return writeFailure(c, 500, "internal_error", "同步查询失败")
}
func decodeSync(c echo.Context, dst any) bool {
	dec := json.NewDecoder(http.MaxBytesReader(c.Response(), c.Request().Body, maxSyncBody))
	dec.DisallowUnknownFields()
	return dec.Decode(dst) == nil && dec.Decode(new(any)) == io.EOF
}
func validateIDs(ids []string) bool {
	seen := make(map[string]bool)
	for i, value := range ids {
		id, err := uuid.Parse(value)
		if err != nil || seen[id.String()] {
			return false
		}
		ids[i] = id.String()
		seen[ids[i]] = true
	}
	return true
}

type stateCursor struct {
	After  string
	Cutoff int64
	Last   bool
}

func (a SyncAPI) signCursor(user string, cur stateCursor) string {
	data, _ := json.Marshal(cur)
	mac := hmac.New(sha256.New, a.key)
	mac.Write([]byte(user))
	mac.Write(data)
	return base64.RawURLEncoding.EncodeToString(append(data, mac.Sum(nil)...))
}
func (a SyncAPI) parseCursor(user, encoded string, last bool) (stateCursor, bool) {
	var cur stateCursor
	raw, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil || len(raw) <= sha256.Size || json.Unmarshal(raw[:len(raw)-sha256.Size], &cur) != nil {
		return cur, false
	}
	return cur, cur.Last == last && hmac.Equal([]byte(encoded), []byte(a.signCursor(user, cur)))
}

type stateItem struct {
	*clientsync.State
	LastMessage **messageResponse `json:"last_message,omitempty"`
}

func (a SyncAPI) state(c echo.Context) error {
	account, ok := CurrentAccount(c)
	if !ok {
		return writeFailure(c, 401, "unauthorized", "请先登录")
	}
	q := c.QueryParams()
	include := q.Get("include_last_message") == "true"
	if q.Has("include_last_message") && !include && q.Get("include_last_message") != "false" {
		return invalidSync(c)
	}
	defaultLimit, maxLimit := 500, 1000
	if include {
		defaultLimit, maxLimit = 50, 100
	}
	f := clientsync.Filter{Limit: defaultLimit, Cutoff: time.Now().UTC().Add(-30 * time.Minute).Truncate(time.Microsecond)}
	if q.Has("ids") {
		f.IDs = strings.Split(q.Get("ids"), ",")
		if q.Has("cursor") || q.Has("limit") || len(f.IDs) > 100 || !validateIDs(f.IDs) {
			return invalidSync(c)
		}
	}
	if q.Has("limit") {
		n, err := strconv.Atoi(q.Get("limit"))
		if err != nil || n < 1 || n > maxLimit {
			return invalidSync(c)
		}
		f.Limit = n
	}
	if q.Has("cursor") {
		cur, valid := a.parseCursor(account.ID, q.Get("cursor"), include)
		if !valid {
			return invalidSync(c)
		}
		f.After, f.Cutoff = cur.After, time.UnixMicro(cur.Cutoff).UTC()
	}
	page, err := a.service.StatePage(c.Request().Context(), account.ID, f, include)
	if err != nil {
		return syncFailure(c, err)
	}
	items := make([]any, 0, len(page.Rows))
	seen := map[string]bool{}
	remaining := maxSyncBytes - 32768
	var next *string
	for i := range page.Rows {
		row := &page.Rows[i]
		seen[row.ID] = true
		value := stateItem{State: row}
		if include {
			var last *messageResponse
			if p := page.Latest[row.ID]; p != nil && len(p.Messages) > 0 {
				m := newClientMessageResponse(p.Messages[0])
				last = &m
			}
			value.LastMessage = &last
		}
		data, err := json.Marshal(value)
		if err != nil {
			return syncFailure(c, err)
		}
		if len(data) > maxSyncBytes-32768 {
			return writeFailure(c, 413, "item_too_large", "单条会话数据过大，请不带正文查询")
		}
		if len(data) > remaining {
			if len(f.IDs) > 0 {
				items = append(items, map[string]any{"id": row.ID, "deferred": true})
				continue
			}
			page.HasMore = true
			break
		}
		items = append(items, json.RawMessage(data))
		remaining -= len(data) + 1
	}
	for _, id := range f.IDs {
		if !seen[id] {
			items = append(items, unavailableItem(id))
		}
	}
	if page.HasMore {
		cursor := a.signCursor(account.ID, stateCursor{page.Rows[len(items)-1].ID, f.Cutoff.UnixMicro(), include})
		next = &cursor
	}
	return writeSuccess(c, 200, map[string]any{"conversations": items, "has_more": page.HasMore, "next_cursor": next})
}

func unavailableItem(id string) map[string]any {
	return map[string]any{"id": id, "error": map[string]any{"code": "conversation_unavailable", "retryable": false}}
}

func validSyncTasks(requests []clientsync.Request, events bool) bool {
	if len(requests) < 1 || len(requests) > 30 {
		return false
	}
	ids := make([]string, len(requests))
	for i, r := range requests {
		ids[i] = r.ID
	}
	if !validateIDs(ids) {
		return false
	}
	for i := range requests {
		r := &requests[i]
		r.ID = ids[i]
		if r.After != nil && *r.After < 0 || r.Before != nil && *r.Before < 1 || r.After != nil && r.Before != nil || r.Through != nil && (r.After == nil || *r.Through < *r.After) {
			return false
		}
		if events {
			if r.After == nil || r.Through == nil || r.Seqs != nil || r.Limit < 0 || r.Limit > 500 {
				return false
			}
			if r.Limit == 0 {
				r.Limit = 200
			}
		} else if r.Seqs != nil {
			if len(r.Seqs) == 0 || len(r.Seqs) > 100 || r.After != nil || r.Before != nil || r.Limit != 0 {
				return false
			}
			seen := map[int64]bool{}
			for _, n := range r.Seqs {
				if n <= 0 || seen[n] {
					return false
				}
				seen[n] = true
			}
			r.Limit = len(r.Seqs)
		} else {
			if r.Limit < 0 || r.Limit > 100 {
				return false
			}
			if r.Limit == 0 {
				r.Limit = 20
			}
		}
	}
	return true
}

func batchItem(item clientsync.Result, events bool) map[string]any {
	req := item.Request
	if item.Unavailable {
		return unavailableItem(req.ID)
	}
	result := map[string]any{"id": req.ID}
	if item.Deferred {
		result["deferred"] = true
	} else if events {
		result["through_seq"], result["next_seq"], result["has_more"], result["events"] = req.Through, item.Next, item.More, item.Events
	} else {
		messages := make([]messageResponse, 0, len(item.Messages.Messages))
		for _, msg := range item.Messages.Messages {
			messages = append(messages, newClientMessageResponse(msg))
		}
		p := item.Messages.Page
		page := map[string]any{"limit": p.Limit, "oldest_seq": p.OldestSeq, "newest_seq": p.NewestSeq, "has_more_before": p.HasMoreBefore, "has_more_after": p.HasMoreAfter}
		if req.After != nil {
			page["through_seq"], page["next_seq"] = req.Through, item.Next
		}
		result["messages"], result["page"] = messages, page
		if item.SourceMessage != nil {
			result["source_message"] = newClientMessageResponse(*item.SourceMessage)
		}
	}
	return result
}

func (a SyncAPI) batch(events bool) echo.HandlerFunc {
	return func(c echo.Context) error {
		account, ok := CurrentAccount(c)
		if !ok {
			return writeFailure(c, 401, "unauthorized", "请先登录")
		}
		var input struct {
			Conversations []clientsync.Request `json:"conversations"`
		}
		if !decodeSync(c, &input) || !validSyncTasks(input.Conversations, events) {
			return invalidSync(c)
		}
		var response syncBuffer
		defer response.close()
		if _, err := io.WriteString(&response, `{"success":true,"data":{"conversations":[`); err != nil {
			return syncFailure(c, err)
		}
		const eventBudget = maxSyncBytes - 8192
		remainingEventBytes := eventBudget
		first := true
		err := a.service.Batch(c.Request().Context(), account.ID, input.Conversations, events, func(r clientsync.Result) error {
			if !first {
				if _, err := io.WriteString(&response, ","); err != nil {
					return err
				}
			}
			first = false
			item := batchItem(r, events)
			if !events {
				return encodeMessagePage(&response, item)
			}
			data, err := json.Marshal(item)
			if err != nil {
				return err
			}
			if len(data) > eventBudget {
				return json.NewEncoder(&response).Encode(map[string]any{"id": r.Request.ID, "error": map[string]any{"code": "item_too_large", "retryable": false}})
			}
			if len(data) > remainingEventBytes {
				return json.NewEncoder(&response).Encode(map[string]any{"id": r.Request.ID, "deferred": true})
			}
			remainingEventBytes -= len(data) + 1
			_, err = response.Write(data)
			return err
		})
		if err != nil {
			return syncFailure(c, err)
		}
		if _, err := io.WriteString(&response, "]}}"); err != nil {
			return syncFailure(c, err)
		}
		reader, err := response.reader()
		if err != nil {
			return syncFailure(c, err)
		}
		return c.Stream(http.StatusOK, echo.MIMEApplicationJSON, reader)
	}
}

// Encode one message at a time so large historical bundles do not force a
// second in-memory copy of the entire page during JSON serialization.
func encodeMessagePage(w io.Writer, item map[string]any) error {
	messages, ok := item["messages"].([]messageResponse)
	if !ok {
		return json.NewEncoder(w).Encode(item)
	}
	delete(item, "messages")
	meta, err := json.Marshal(item)
	if err != nil {
		return err
	}
	if _, err = w.Write(meta[:len(meta)-1]); err != nil {
		return err
	}
	if _, err = io.WriteString(w, `,"messages":[`); err != nil {
		return err
	}
	enc := json.NewEncoder(w)
	for i := range messages {
		if i > 0 {
			if _, err = io.WriteString(w, ","); err != nil {
				return err
			}
		}
		if err = enc.Encode(messages[i]); err != nil {
			return err
		}
	}
	_, err = io.WriteString(w, "]}")
	return err
}
