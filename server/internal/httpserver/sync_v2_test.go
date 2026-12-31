package httpserver

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"app/internal/realtime"
	"app/internal/store"
	"github.com/google/uuid"
	"github.com/gorilla/websocket"
)

func TestSyncV2MessageLocationAndGroupCard(t *testing.T) {
	s, db := newTestRouter(t)
	defer s.Close()
	now := time.Now().UTC()
	owner := insertTestUser(t, db, "card@sync.test", "Owner", store.UserStatusActive, now)
	other := insertTestUser(t, db, "reader@sync.test", "Reader", store.UserStatusActive, now)
	cookie := loginAsUser(t, s, owner.Email)
	g := insertTestConversation(t, db, testConversationInput{createdByUserID: owner.ID, kind: store.ConversationKindGroup, memberIDs: []string{owner.ID}, name: "team", now: now, lastMessageSeq: 1})
	m := insertTestMessage(t, db, g.ID, owner.ID, 1, "hello", now)
	input := map[string]any{"message_id": m.ID, "conversation_id": g.ID}
	const path = "/api/client/v2/sync/locate"
	resp, data := postJSON(t, s, path, input, cookie)
	if resp.StatusCode != 200 || data["data"].(map[string]any)["seq"] != float64(1) {
		t.Fatal(data)
	}
	resp, data = postJSON(t, s, path, input, loginAsUser(t, s, other.Email))
	if resp.StatusCode != 404 {
		t.Fatal(data)
	}
	// 模拟升级前创建、没有排期的旧群。
	if err := db.Exec("UPDATE conversations SET avatar_next_generate_at=NULL WHERE id=?", g.ID).Error; err != nil {
		t.Fatal(err)
	}
	resp, data = postJSON(t, s, "/api/client/v2/resolve/groups?include_members=false", map[string]any{"items": []any{map[string]any{"id": g.ID}}}, cookie)
	if resp.StatusCode != 200 {
		t.Fatal(data)
	}
	var scheduled store.Conversation
	if err := db.First(&scheduled, "id=?", g.ID).Error; err != nil || scheduled.AvatarNextGenerateAt == nil {
		t.Fatal("旧群未按需排期", err)
	}
	card := data["data"].(map[string]any)["groups"].([]any)[0].(map[string]any)
	if card["members"] != nil || card["member_count"] != float64(1) || card["basic"] != true {
		t.Fatal(card)
	}
	if err := db.Model(&store.ConversationMember{}).Where("conversation_id=? AND member_id=?", g.ID, owner.ID).Update("history_visible_from_seq", 2).Error; err != nil {
		t.Fatal(err)
	}
	resp, data = postJSON(t, s, path, input, cookie)
	if resp.StatusCode != 404 {
		t.Fatal(data)
	}
}

func TestSyncV2LastMessageEventsAndMixedSockets(t *testing.T) {
	server, db := newTestRouter(t)
	defer server.Close()
	now := time.Now().UTC()
	user := insertTestUser(t, db, "sender@sync.test", "Sender", store.UserStatusActive, now)
	cookie := loginAsUser(t, server, user.Email)
	group := insertTestConversation(t, db, testConversationInput{createdByUserID: user.ID, kind: store.ConversationKindGroup, memberIDs: []string{user.ID}, name: "Test", now: now})
	v1 := dialClientWebSocket(t, server, cookie)
	v2, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http")+"/api/client/v2/ws", http.Header{"Cookie": {cookie.String()}})
	if err != nil {
		t.Fatal(err)
	}
	defer v2.Close()
	read := func(ws *websocket.Conn, version int, event, stream string, seq int64) {
		t.Helper()
		_ = ws.SetReadDeadline(time.Now().Add(3 * time.Second))
		var e realtime.Envelope
		if err := ws.ReadJSON(&e); err != nil {
			t.Fatal(err)
		}
		if e.V != version || e.Event != event || e.Stream != stream || e.Seq != seq || (seq > 0 && e.ConversationID != group.ID) {
			t.Fatalf("bad event %+v", e)
		}
	}
	read(v1, 1, "system.ready", "", 0)
	read(v2, 2, "system.ready", "system", 0)
	if err := v2.WriteJSON(realtime.Envelope{V: 2, Kind: realtime.KindRequest, Method: "system.ping", ID: "ping-1"}); err != nil {
		t.Fatal(err)
	}
	var ack realtime.Envelope
	if err := v2.ReadJSON(&ack); err != nil || ack.V != 2 || ack.Kind != realtime.KindResponse || ack.ReplyTo != "ping-1" || ack.OK == nil || !*ack.OK {
		t.Fatalf("心跳应答不匹配: %+v, %v", ack, err)
	}
	path := "/api/client/conversations/" + group.ID + "/messages"
	resp, data := postJSON(t, server, path, map[string]any{"client_message_id": uuid.NewString(), "body": map[string]string{"type": "text", "content": "你好"}}, cookie)
	if resp.StatusCode != 200 && resp.StatusCode != 201 {
		t.Fatal(data)
	}
	msg := data["data"].(map[string]any)["message"].(map[string]any)
	id := msg["id"].(string)
	read(v1, 1, "message.created", "", 0)
	read(v2, 2, "message.created", "message", 1)
	resp, data = putJSON(t, server, path+"/"+id+"/reactions", map[string]any{"text": "赞", "reacted": true}, cookie)
	if resp.StatusCode != 200 {
		t.Fatal(data)
	}
	read(v1, 1, "message.reactions_updated", "", 0)
	read(v2, 2, "message.reactions_updated", "conversation_event", 1)
	const prefix = "/api/client/v2/sync/"
	for _, flag := range []string{"", "&include_last_message=false", "&include_last_message=true"} {
		resp, data = getJSON(t, server, prefix+"state?ids="+group.ID+flag, cookie)
		if resp.StatusCode != 200 {
			t.Fatal(data)
		}
		row := data["data"].(map[string]any)["conversations"].([]any)[0].(map[string]any)
		last, found := row["last_message"]
		if found != (flag == "&include_last_message=true") || row["last_message_seq"] != float64(1) || row["last_event_seq"] != float64(1) || row["last_message_at"] == nil {
			t.Fatalf("bad state %v", row)
		}
		if found && (last.(map[string]any)["id"] != id || last.(map[string]any)["reaction_version"] != float64(1)) {
			t.Fatalf("bad preview %v", last)
		}
	}
	resp, data = postJSON(t, server, path+"/"+id+"/revoke", map[string]any{}, cookie)
	if resp.StatusCode != 200 {
		t.Fatal(data)
	}
	read(v1, 1, "message.updated", "", 0)
	read(v2, 2, "message.revoked", "conversation_event", 2)
	read(v1, 1, "message.created", "", 0)
	read(v2, 2, "message.created", "message", 2)
	for _, endpoint := range []string{"messages", "events"} {
		resp, data = postJSON(t, server, prefix+endpoint, map[string]any{"conversations": []map[string]any{{"id": group.ID, "after_seq": 0, "through_seq": 2, "limit": 1}}}, cookie)
		if resp.StatusCode != 200 {
			t.Fatal(data)
		}
		row := data["data"].(map[string]any)["conversations"].([]any)[0].(map[string]any)
		if endpoint == "messages" {
			first := row["messages"].([]any)[0].(map[string]any)
			if first["body"] != nil || first["revoked_at"] == nil || row["page"].(map[string]any)["next_seq"] != float64(1) {
				t.Fatalf("bad revoked page %v", row)
			}
		} else if row["next_seq"] != float64(1) || row["has_more"] != true || row["events"].([]any)[0].(map[string]any)["type"] != "message.reactions_updated" {
			t.Fatalf("bad event page %v", row)
		}
	}
}

func TestSyncV2MessagesUsesCountBudgetBeyondEightMiB(t *testing.T) {
	server, db := newTestRouter(t)
	defer server.Close()
	now := time.Now().UTC()
	user := insertTestUser(t, db, "batch@sync.test", "Batch", store.UserStatusActive, now)
	cookie := loginAsUser(t, server, user.Email)
	// 500 valid 5,000-rune texts exceed 8 MiB even without JSON metadata.
	content := strings.Repeat("𠮷", 5000)
	var requests []map[string]any
	for i := 0; i < 6; i++ {
		head := int64(100)
		if i == 5 {
			head = 1
		}
		group := insertTestConversation(t, db, testConversationInput{
			createdByUserID: user.ID, kind: store.ConversationKindGroup, memberIDs: []string{user.ID},
			name: "Group", now: now, lastMessageSeq: head, lastMessageAt: &now,
		})
		for seq := int64(1); seq <= head; seq++ {
			insertTestMessage(t, db, group.ID, user.ID, seq, content, now)
		}
		requests = append(requests, map[string]any{"id": group.ID, "after_seq": 0, "limit": 100})
	}
	resp, body := postJSON(t, server, "/api/client/v2/sync/messages", map[string]any{"conversations": requests}, cookie)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("sync status = %d", resp.StatusCode)
	}
	rows := body["data"].(map[string]any)["conversations"].([]any)
	if len(rows) != len(requests) {
		t.Fatalf("returned %d items, want %d", len(rows), len(requests))
	}
	for i, raw := range rows {
		item := raw.(map[string]any)
		if i == 5 {
			if item["deferred"] != true || item["page"] != nil {
				t.Fatal("sixth conversation must be deferred without advancing its cursor")
			}
			continue
		}
		messages, _ := item["messages"].([]any)
		if len(messages) != 100 || item["page"].(map[string]any)["next_seq"] != float64(100) {
			t.Fatalf("conversation %d: got %d messages, deferred=%v, error=%v", i+1, len(messages), item["deferred"], item["error"])
		}
	}
}

func TestSyncV2StateLimitsWithLastMessage(t *testing.T) {
	server, db := newTestRouter(t)
	defer server.Close()
	now := time.Now().UTC()
	user := insertTestUser(t, db, "limits@sync.test", "Limits", store.UserStatusActive, now)
	cookie := loginAsUser(t, server, user.Email)
	for i := 0; i < 101; i++ {
		insertTestConversation(t, db, testConversationInput{createdByUserID: user.ID, kind: store.ConversationKindGroup, memberIDs: []string{user.ID}, name: "Group", now: now})
	}
	const path = "/api/client/v2/sync/state?"
	for _, tc := range []struct {
		query string
		count int
	}{
		{"include_last_message=true", 50},
		{"include_last_message=true&limit=100", 100},
		{"include_last_message=true&limit=101", 0},
		{"include_last_message=false&limit=101", 101},
		{"limit=1001", 0},
	} {
		resp, body := getJSON(t, server, path+tc.query, cookie)
		if tc.count == 0 {
			if resp.StatusCode != http.StatusBadRequest {
				t.Fatalf("%s: got status %d, want 400", tc.query, resp.StatusCode)
			}
			continue
		}
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("%s: %v", tc.query, body)
		}
		page := body["data"].(map[string]any)
		if n := len(page["conversations"].([]any)); n != tc.count {
			t.Fatalf("%s: returned %d conversations, want %d", tc.query, n, tc.count)
		}
		if tc.count < 101 && (page["has_more"] != true || page["next_cursor"] == nil) {
			t.Fatalf("%s: missing continuation", tc.query)
		}
	}
}

func TestSyncV2CursorAndCompactGroupAccess(t *testing.T) {
	server, db := newTestRouter(t)
	defer server.Close()
	now := time.Now().UTC()
	owner := insertTestUser(t, db, "owner@sync.test", "Owner", store.UserStatusActive, now)
	outsider := insertTestUser(t, db, "other@sync.test", "Other", store.UserStatusActive, now)
	co := loginAsUser(t, server, owner.Email)
	cx := loginAsUser(t, server, outsider.Email)
	var group store.Conversation
	for i := 0; i < 2; i++ {
		group = insertTestConversation(t, db, testConversationInput{createdByUserID: owner.ID, kind: store.ConversationKindGroup, memberIDs: []string{owner.ID}, name: "Private", now: now})
	}
	const path = "/api/client/v2/sync/state?limit=1&include_last_message=true"
	resp, data := getJSON(t, server, path, co)
	if resp.StatusCode != 200 {
		t.Fatal(data)
	}
	page := data["data"].(map[string]any)
	first := page["conversations"].([]any)[0].(map[string]any)
	if last, present := first["last_message"]; !present || last != nil {
		t.Fatalf("empty preview %v", first)
	}
	next := path + "&cursor=" + page["next_cursor"].(string)
	resp, data = getJSON(t, server, next, co)
	if resp.StatusCode != 200 || data["data"].(map[string]any)["conversations"].([]any)[0].(map[string]any)["id"] == first["id"] {
		t.Fatalf("bad cursor %v", data)
	}
	resp, _ = getJSON(t, server, next, cx)
	if resp.StatusCode != 400 {
		t.Fatalf("cursor replay status %d", resp.StatusCode)
	}
	req := map[string]any{"id": group.ID}
	refs := map[string]any{"items": []any{req}}
	resolve := func(c *http.Cookie) map[string]any {
		t.Helper()
		resp, data := postJSON(t, server, "/api/client/v2/resolve/groups", refs, c)
		if resp.StatusCode != 200 {
			t.Fatal(data)
		}
		return data["data"].(map[string]any)
	}
	g := resolve(co)["groups"].([]any)[0].(map[string]any)
	if owners := g["members"].(map[string]any)["user"].(map[string]any)["owner"].([]any); len(owners) != 1 || owners[0] != owner.ID {
		t.Fatal(g)
	}
	req["version"] = g["version"]
	if resolve(co)["unchanged"].([]any)[0] != group.ID || resolve(cx)["removed"].([]any)[0] != group.ID {
		t.Fatal("bad group version or authorization")
	}
	app := insertTestApp(t, db, store.App{Name: "群助手", Enabled: true})
	if err := db.Create(&store.ConversationMember{ConversationID: group.ID, MemberType: "app", MemberID: app.ID, Role: "member", JoinedAt: now}).Error; err != nil {
		t.Fatal(err)
	}
	updated := resolve(co)["groups"].([]any)[0].(map[string]any)
	apps := updated["members"].(map[string]any)["app"].(map[string]any)["member"].([]any)
	if updated["version"].(float64) <= g["version"].(float64) || len(apps) != 1 || apps[0] != app.ID {
		t.Fatalf("群成员变更未反映在快照中：%v", updated)
	}
	if err := db.Model(&store.Conversation{}).Where("id=?", group.ID).Updates(map[string]any{"visibility": "public", "announcement": "仅群内可见"}).Error; err != nil {
		t.Fatal(err)
	}
	req["version"] = resolve(co)["groups"].([]any)[0].(map[string]any)["version"]
	public := resolve(cx)
	visible := public["groups"].([]any)[0].(map[string]any)
	if visible["members"] != nil || visible["announcement"] != nil || visible["posting_policy"] != nil || len(public["unchanged"].([]any)) != 0 {
		t.Fatalf("非成员不能复用相同版本的完整群资料：%v", public)
	}
}

func TestResolveV2LimitsAndContract(t *testing.T) {
	server, db := newTestRouter(t)
	defer server.Close()
	viewer := insertTestUser(t, db, "limits@resolve.test", "Viewer", store.UserStatusActive, time.Now().UTC())
	cookie := loginAsUser(t, server, viewer.Email)
	for kind, limit := range map[string]int{"users": 500, "groups": 30, "apps": 100} {
		t.Run(kind, func(t *testing.T) {
			path := "/api/client/v2/resolve/" + kind
			items := make([]map[string]any, limit+1)
			for i := range items {
				items[i] = map[string]any{"id": uuid.NewString(), "version": 0}
			}
			request := map[string]any{"items": items[:limit]}
			if resp, _ := postJSON(t, server, path, request); resp.StatusCode != http.StatusUnauthorized {
				t.Fatalf("未登录时返回 %d", resp.StatusCode)
			}
			resp, body := postJSON(t, server, path, request, cookie)
			if resp.StatusCode != http.StatusOK {
				t.Fatal(body)
			}
			data := requireSuccess(t, body)
			if len(data) != 4 || len(data[kind].([]any)) != 0 || len(data["deferred"].([]any)) != 0 || len(data["unchanged"].([]any)) != 0 || len(data["removed"].([]any)) != limit {
				t.Fatalf("达到批量上限时返回结构错误：%v", data)
			}
			for i, id := range data["removed"].([]any) {
				if id != items[i]["id"] {
					t.Fatalf("无效的移除项：%v", id)
				}
			}
			for _, invalid := range []map[string]any{
				{"items": items}, {"items": []any{}}, {"entities": items[:1]},
				{"items": []any{items[0], map[string]any{"id": strings.ToUpper(items[0]["id"].(string))}}},
				{"items": []any{map[string]any{"id": "invalid"}}},
				{"items": []any{map[string]any{"id": viewer.ID, "version": -1}}},
				{"items": []any{map[string]any{"id": viewer.ID, "type": "user"}}},
			} {
				resp, body := postJSON(t, server, path, invalid, cookie)
				if resp.StatusCode != http.StatusBadRequest {
					t.Fatalf("非法请求返回 %d：%v", resp.StatusCode, body)
				}
				requireError(t, body, "invalid_request")
			}
		})
	}
	legacy := map[string]any{"entities": []any{map[string]any{"id": viewer.ID, "type": "user"}}}
	if resp, _ := postJSON(t, server, "/api/client/v2/entities/resolve", legacy, cookie); resp.StatusCode != http.StatusNotFound {
		t.Fatalf("旧版 V2 混合查询入口未移除：%d", resp.StatusCode)
	}
}

func TestResolveV2UserAndAppVersions(t *testing.T) {
	server, db := newTestRouter(t)
	defer server.Close()
	now := time.Now().UTC()
	viewer := insertTestUser(t, db, "viewer@resolve.test", "Viewer", store.UserStatusActive, now)
	peer := insertTestUser(t, db, "peer@resolve.test", "Peer", store.UserStatusActive, now)
	cookie := loginAsUser(t, server, viewer.Email)
	app := insertTestApp(t, db, store.App{Name: "受限应用", Enabled: true, CreatorUserID: &peer.ID, Visibility: store.AppVisibilityRestricted})
	grant := store.AppUserGrant{AppID: app.ID, UserID: viewer.ID, CreatedAt: now}
	if err := db.Create(&grant).Error; err != nil {
		t.Fatal(err)
	}
	resolve := func(kind string, item map[string]any) map[string]any {
		t.Helper()
		resp, body := postJSON(t, server, "/api/client/v2/resolve/"+kind, map[string]any{"items": []any{item}}, cookie)
		if resp.StatusCode != http.StatusOK {
			t.Fatal(body)
		}
		return requireSuccess(t, body)
	}
	userItem, appItem := map[string]any{"id": peer.ID}, map[string]any{"id": app.ID}
	for kind, item := range map[string]map[string]any{"users": userItem, "apps": appItem} {
		row := resolve(kind, item)[kind].([]any)[0].(map[string]any)
		if _, ok := row["online"].(bool); !ok || row["id"] != item["id"] || row["version"] == nil {
			t.Fatal(row)
		}
		item["version"] = row["version"]
		data := resolve(kind, item)
		if len(data[kind].([]any)) != 0 || data["unchanged"].([]any)[0] != item["id"] {
			t.Fatal(data)
		}
	}
	if err := db.Model(&store.User{}).Where("id=?", peer.ID).Update("name", "新名称").Error; err != nil {
		t.Fatal(err)
	}
	updated := resolve("users", userItem)["users"].([]any)[0].(map[string]any)
	if updated["name"] != "新名称" || updated["version"].(float64) <= userItem["version"].(float64) {
		t.Fatal(updated)
	}
	if err := db.Delete(&grant).Error; err != nil {
		t.Fatal(err)
	}
	if data := resolve("apps", appItem); len(data["removed"].([]any)) != 0 || len(data["unchanged"].([]any)) != 1 || data["unchanged"].([]any)[0] != app.ID {
		t.Fatalf("撤销使用授权不应使已有的应用资料失效：%v", data)
	}
	if err := db.Model(&store.User{}).Where("id=?", peer.ID).Update("status", store.UserStatusDisabled).Error; err != nil {
		t.Fatal(err)
	}
	if data := resolve("apps", appItem); len(data["removed"].([]any)) != 1 || data["removed"].([]any)[0] != app.ID || len(data["unchanged"].([]any)) != 0 {
		t.Fatalf("创建者停用后不能复用应用资料：%v", data)
	}
	if data := resolve("users", userItem); len(data["removed"].([]any)) != 0 || len(data["users"].([]any)) != 1 || data["users"].([]any)[0].(map[string]any)["id"] != peer.ID {
		t.Fatal(data)
	}
	_, body := getJSON(t, server, "/api/client/v2/sync/contacts", cookie)
	for _, id := range requireSuccess(t, body)["user_ids"].([]any) {
		if id == peer.ID {
			t.Fatal("停用用户仍出现在目录中")
		}
	}
	_, legacy := postJSON(t, server, "/api/client/users/resolve", map[string]any{"user_ids": []string{peer.ID}}, cookie)
	if len(requireSuccess(t, legacy)["users"].([]any)) != 0 {
		t.Fatal("V1 的用户筛选规则不应更改")
	}
}

func TestSyncV2ParentTopicEvents(t *testing.T) {
	server, db := newTestRouter(t)
	defer server.Close()
	now := time.Now().UTC()
	owner := insertTestUser(t, db, "author@topic-sync.test", "Author", store.UserStatusActive, now)
	observer := insertTestUser(t, db, "observer@topic-sync.test", "Reader", store.UserStatusActive, now)
	parent := insertTestConversation(t, db, testConversationInput{createdByUserID: owner.ID, kind: store.ConversationKindGroup, memberIDs: []string{owner.ID, observer.ID}, name: "Topic parent", now: now, lastMessageSeq: 7, lastMessageAt: &now})
	source := insertTestMessage(t, db, parent.ID, owner.ID, 7, "discuss", now)
	author := loginAsUser(t, server, owner.Email)
	reader := loginAsUser(t, server, observer.Email)
	v1 := dialClientWebSocket(t, server, reader)
	v2, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http")+"/api/client/v2/ws", http.Header{"Cookie": {reader.String()}})
	if err != nil {
		t.Fatal(err)
	}
	defer v2.Close()
	read := func(c *websocket.Conn, name string) realtime.Envelope {
		t.Helper()
		_ = c.SetReadDeadline(time.Now().Add(3 * time.Second))
		var frame realtime.Envelope
		if err := c.ReadJSON(&frame); err != nil {
			t.Fatal(err)
		}
		if frame.Event != name {
			t.Fatalf("got %s, want %s", frame.Event, name)
		}
		return frame
	}
	read(v1, "system.ready")
	read(v2, "system.ready")
	var topicID string
	checkEvent := func(name string, seq int64) {
		t.Helper()
		old, current := read(v1, name), read(v2, name)
		var legacy topicEventResponse
		if err := json.Unmarshal(old.Payload, &legacy); err != nil || old.V != 1 || old.Seq != 0 || legacy.ConversationID != topicID || legacy.ParentConversationID != parent.ID || legacy.SourceMessageID != source.ID {
			t.Fatalf("unexpected V1 event %s: %s", name, old.Payload)
		}
		var payload map[string]any
		if err := json.Unmarshal(current.Payload, &payload); err != nil {
			t.Fatal(err)
		}
		if current.V != 2 || current.Stream != "conversation_event" || current.ConversationID != parent.ID || current.Seq != seq || payload["topic_id"] != topicID || payload["message_id"] != source.ID || payload["message_seq"] != float64(source.Seq) {
			t.Fatalf("unexpected V2 event %+v: %s", current, current.Payload)
		}
	}
	createPath := "/api/client/conversations/" + parent.ID + "/messages/" + source.ID + "/topic"
	resp, created := postJSON(t, server, createPath, map[string]any{}, author)
	if resp.StatusCode != http.StatusCreated {
		t.Fatal(created)
	}
	topicID = created["data"].(map[string]any)["conversation"].(map[string]any)["id"].(string)
	checkEvent("topic.created", 1)
	resp, repeated := postJSON(t, server, createPath, map[string]any{}, author)
	if resp.StatusCode != 200 || repeated["data"].(map[string]any)["created"] != false {
		t.Fatal(repeated)
	}
	for range 2 {
		resp, archived := postJSON(t, server, "/api/client/conversations/topics/"+topicID+"/archive", map[string]any{}, author)
		if resp.StatusCode != 200 {
			t.Fatal(archived)
		}
	}
	checkEvent("topic.archived", 2)
	// The observer never joined the topic. Both changes must still be discoverable
	// by synchronizing the parent, with no new message or changed read position there.
	resp, state := getJSON(t, server, "/api/client/v2/sync/state?ids="+parent.ID, reader)
	if resp.StatusCode != 200 {
		t.Fatal(state)
	}
	head := state["data"].(map[string]any)["conversations"].([]any)[0].(map[string]any)
	if head["last_message_seq"] != float64(7) || head["last_event_seq"] != float64(2) || head["last_read_seq"] != float64(0) {
		t.Fatal(head)
	}
	events := func() []any {
		t.Helper()
		resp, body := postJSON(t, server, "/api/client/v2/sync/events", map[string]any{"conversations": []any{map[string]any{"id": parent.ID, "after_seq": 0, "through_seq": 2}}}, reader)
		if resp.StatusCode != 200 {
			t.Fatal(body)
		}
		return body["data"].(map[string]any)["conversations"].([]any)[0].(map[string]any)["events"].([]any)
	}
	changes := events()
	if len(changes) != 2 {
		t.Fatal(changes)
	}
	for i, name := range []string{"topic.created", "topic.archived"} {
		e := changes[i].(map[string]any)
		if e["type"] != name || e["seq"] != float64(i+1) || e["message_id"] != source.ID || e["message_seq"] != float64(7) || e["payload"].(map[string]any)["topic_id"] != topicID {
			t.Fatal(e)
		}
	}
	if err := db.Model(&store.ConversationMember{}).Where("conversation_id=? AND member_id=?", parent.ID, observer.ID).Update("history_visible_from_seq", 8).Error; err != nil {
		t.Fatal(err)
	}
	if changes := events(); len(changes) != 0 {
		t.Fatalf("hidden source leaked: %v", changes)
	}
}

func TestSyncV2TopicScopeAndExpiredEvents(t *testing.T) {
	server, db := newTestRouter(t)
	defer server.Close()
	now := time.Now().UTC()
	old := now.Add(-time.Hour)
	member := insertTestUser(t, db, "participant@topic.test", "Participant", store.UserStatusActive, now)
	cookie := loginAsUser(t, server, member.Email)
	group := insertTestConversation(t, db, testConversationInput{createdByUserID: member.ID, kind: store.ConversationKindGroup, memberIDs: []string{member.ID}, name: "parent", now: old, lastMessageSeq: 1})
	source := insertTestMessage(t, db, group.ID, member.ID, 1, "topic source", old)
	topic := store.Conversation{ID: uuid.NewString(), Kind: store.ConversationKindTopic, CreatedByUserID: member.ID, Name: "topic", Status: store.ConversationStatusActive, PostingPolicy: store.ConversationPostingPolicyOpen, Visibility: store.ConversationVisibilityPrivate, CreatedAt: old, LastMessageSeq: 1, LastMessageAt: &old}
	if err := db.Create(&topic).Error; err != nil {
		t.Fatal(err)
	}
	link := store.ConversationTopic{ConversationID: topic.ID, ParentConversationID: group.ID, SourceMessageID: source.ID, SourceMessageSeq: 1, SourceMessageBody: source.Body, SourceSenderType: source.SenderType, SourceSenderID: source.SenderID, CreatedByUserID: member.ID, CreatedAt: old}
	if err := db.Create(&link).Error; err != nil {
		t.Fatal(err)
	}
	const state = "/api/client/v2/sync/state"
	lookup := func(path string) map[string]any {
		t.Helper()
		resp, data := getJSON(t, server, path, cookie)
		if resp.StatusCode != 200 {
			t.Fatalf("state %v", data)
		}
		for _, r := range data["data"].(map[string]any)["conversations"].([]any) {
			item := r.(map[string]any)
			if item["id"] == topic.ID {
				return item
			}
		}
		return nil
	}
	if lookup(state) != nil || lookup(state + "?ids=" + topic.ID)["participating"] != false {
		t.Fatal("readable non-participant topic should be on demand")
	}
	insertTestMessage(t, db, topic.ID, member.ID, 1, "reply", now)
	resp, history := postJSON(t, server, "/api/client/v2/sync/messages", map[string]any{"conversations": []any{map[string]any{"id": topic.ID, "limit": 1}}}, cookie)
	if resp.StatusCode != 200 {
		t.Fatal(history)
	}
	entry := history["data"].(map[string]any)["conversations"].([]any)[0].(map[string]any)
	list := entry["messages"].([]any)
	root, ok := entry["source_message"].(map[string]any)
	if !ok || root["id"] != source.ID || root["conversation_id"] != group.ID || root["seq"] != float64(source.Seq) || len(list) != 1 || list[0].(map[string]any)["seq"] != float64(1) || entry["page"].(map[string]any)["oldest_seq"] != float64(1) {
		t.Fatalf("bad topic header %v", entry)
	}
	if item := lookup(state + "?ids=" + topic.ID + "&include_last_message=true"); item["last_message"].(map[string]any)["seq"] != float64(1) {
		t.Fatalf("bad topic preview %v", item)
	}
	participant := store.ConversationTopicParticipant{ConversationID: topic.ID, ParticipantID: member.ID, ParticipantType: "user", JoinedReason: store.TopicParticipantReasonManual, JoinedAt: old, HistoryVisibleFromSeq: 1}
	if err := db.Create(&participant).Error; err != nil {
		t.Fatal(err)
	}
	if item := lookup(state); item == nil || item["participating"] != true || item["parent_conversation_id"] != group.ID || item["members"] != nil {
		t.Fatalf("missing unread topic: %v", item)
	}
	if err := db.Model(&participant).Update("last_read_seq", 1).Error; err != nil {
		t.Fatal(err)
	}
	if lookup(state) != nil {
		t.Fatal("dormant topic in active set")
	}
	if err := db.Model(&store.ConversationMember{}).Where("conversation_id=? AND member_id=?", group.ID, member.ID).Update("history_visible_from_seq", 2).Error; err != nil {
		t.Fatal(err)
	}
	if item := lookup(state + "?ids=" + topic.ID); item["error"] == nil || item["parent_conversation_id"] != nil {
		t.Fatalf("invisible topic %v", item)
	}
	if err := db.Exec("UPDATE conversations SET last_event_seq=3 WHERE id=?", group.ID).Error; err != nil {
		t.Fatal(err)
	}
	for i := int64(1); i <= 3; i++ {
		e := store.ConversationEvent{ConversationID: group.ID, Seq: i, EventType: store.EventChoiceUpdated, MessageID: uuid.NewString(), MessageSeq: i, Payload: []byte("{}"), CreatedAt: now}
		if i == 2 {
			e.CreatedAt = now.AddDate(0, 0, -150)
		}
		if err := db.Create(&e).Error; err != nil {
			t.Fatal(err)
		}
	}
	for _, target := range []int{2, 3} {
		resp, body := postJSON(t, server, "/api/client/v2/sync/events", map[string]any{"conversations": []any{map[string]any{"id": group.ID, "after_seq": 0, "through_seq": target}}}, cookie)
		if resp.StatusCode != 200 {
			t.Fatal(body)
		}
		item := body["data"].(map[string]any)["conversations"].([]any)[0].(map[string]any)
		if item["next_seq"] != float64(target) || len(item["events"].([]any)) != target-2 || item["has_more"] != false {
			t.Fatal(item)
		}
	}
}
