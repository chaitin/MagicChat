package httpserver

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"app/internal/application/clientsync"
	"app/internal/store"
	"github.com/gorilla/websocket"
)

func TestContactSnapshotV2(t *testing.T) {
	server, db := newTestRouter(t)
	defer server.Close()
	now := time.Now().UTC()
	u := insertTestUser(t, db, "me@dir.test", "甲", store.UserStatusActive, now)
	other := insertTestUser(t, db, "other@dir.test", "乙", store.UserStatusActive, now)
	cookie := loginAsUser(t, server, u.Email)
	makeGroup := func(name string, owner string) string {
		return insertTestConversation(t, db, testConversationInput{createdByUserID: owner, kind: store.ConversationKindGroup, memberIDs: []string{owner}, name: name, now: now}).ID
	}
	mine := makeGroup("本群", u.ID)
	public := makeGroup("公开", other.ID)
	hidden := makeGroup("不可见", other.ID)
	if err := db.Model(&store.Conversation{}).Where("id IN ?", []string{mine, hidden}).Update("visibility", store.ConversationVisibilityPrivate).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&store.Conversation{}).Where("id=?", public).Update("visibility", store.ConversationVisibilityPublic).Error; err != nil {
		t.Fatal(err)
	}
	app := insertTestApp(t, db, store.App{Name: "我的应用", Enabled: true, CreatorUserID: &u.ID, Visibility: store.AppVisibilityRestricted})
	read := func() clientsync.ContactDirectory {
		t.Helper()
		resp, data := getJSON(t, server, "/api/client/v2/sync/contacts", cookie)
		if resp.StatusCode != 200 {
			t.Fatalf("%d: %v", resp.StatusCode, data)
		}
		raw, err := json.Marshal(data["data"])
		if err != nil {
			t.Fatal(err)
		}
		var got clientsync.ContactDirectory
		dec := json.NewDecoder(strings.NewReader(string(raw)))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&got); err != nil {
			t.Fatal(err)
		}
		return got
	}
	first := read()
	if first.DirectoryMode != store.ContactDirectoryModeOrganization {
		t.Fatalf("初始目录模式错误：%s", first.DirectoryMode)
	}
	if len(first.UserIDs) != 2 || len(first.JoinedGroupIDs) != 1 || first.JoinedGroupIDs[0] != mine || len(first.PublicGroupIDs) != 1 || first.PublicGroupIDs[0] != public || len(first.OwnedAppIDs) != 1 || first.OwnedAppIDs[0] != app.ID {
		t.Fatalf("目录范围错误 %+v", first)
	}
	ws, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http")+"/api/client/v2/ws", http.Header{"Cookie": {cookie.String()}})
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	var ready struct {
		Event   string
		Payload map[string]any
	}
	_ = ws.SetReadDeadline(time.Now().Add(3 * time.Second))
	if err := ws.ReadJSON(&ready); err != nil || ready.Event != "system.ready" || len(ready.Payload) != 0 {
		t.Fatalf("就绪帧不应携带通讯录数据 %+v %v", ready, err)
	}
	if err := db.Save(&store.AppSettings{ID: store.AppSettingsID, AppName: "测试", OrganizationName: "测试", ContactDirectoryMode: store.ContactDirectoryModeFriends}).Error; err != nil {
		t.Fatal(err)
	}
	restricted := read()
	if restricted.DirectoryMode != store.ContactDirectoryModeFriends || len(restricted.UserIDs) != 1 || restricted.UserIDs[0] != u.ID {
		t.Fatalf("未遵循现有通讯录可见性：%+v", restricted)
	}
}
