package httpserver

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"image"
	"image/color"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"app/internal/media"
	"app/internal/store"
	"github.com/HugoSmits86/nativewebp"
	"github.com/google/uuid"
)

const myStickers = "/api/client/me/stickers"
const stickerDetails = "/api/client/stickers/"

func uploadSticker(t *testing.T, server *httptest.Server, cookie *http.Cookie, name string, file []byte) (int, map[string]any) {
	t.Helper()
	var body bytes.Buffer
	w := multipart.NewWriter(&body)
	if err := w.WriteField("name", name); err != nil {
		t.Fatal(err)
	}
	part, err := w.CreateFormFile("file", "animated.webp")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = part.Write(file); err != nil {
		t.Fatal(err)
	}
	if err = w.Close(); err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequest(http.MethodPost, server.URL+myStickers, &body)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", w.FormDataContentType())
	req.Header.Set("Origin", req.URL.Scheme+"://"+req.URL.Host)
	req.AddCookie(cookie)
	resp, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var payload map[string]any
	if err = json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		t.Fatal(err)
	}
	return resp.StatusCode, payload
}

func TestStickerLibrary(t *testing.T) {
	s3, objects := newFakeS3Server(t)
	defer s3.Close()
	server, db := newTemporaryFileTestRouter(t, s3.URL, "assets.example.test")
	defer server.Close()
	now := time.Now().UTC()
	alice := insertTestUser(t, db, "alice@example.com", "Alice", store.UserStatusActive, now)
	bob := insertTestUser(t, db, "bob@example.com", "Bob", store.UserStatusActive, now)
	a, b := loginAsUser(t, server, alice.Email), loginAsUser(t, server, bob.Email)
	resp, _ := getJSON(t, server, stickerDetails+"builtin:0002")
	if resp.StatusCode != 401 {
		t.Fatal("未登录时可以访问详情")
	}
	_, body := getJSON(t, server, myStickers, a)
	data := requireSuccess(t, body)
	builtin := data["builtin_items"].([]any)
	if len(builtin) != 36 || len(data["items"].([]any)) != 0 {
		t.Fatal("初始列表异常")
	}
	var names strings.Builder
	for _, item := range builtin {
		names.WriteString(item.(map[string]any)["name"].(string))
	}
	const wantOrder = "😀😘🥳😭🥺🤑🤒😴🥵😵🤐🫣😨🤬🤡😂🤫🫪😜" + "🤝🖕👌🫰🤙✌🤟👋🫶👏" + "🔥💯🎉🏆🚀🫂💔"
	if names.String() != wantOrder {
		t.Fatalf("内置表情展示顺序错误：%s", names.String())
	}
	// 编号 14 的火焰已移到其他表情区，详情和收藏必须仍按原编号取图。
	_, body = getJSON(t, server, stickerDetails+"builtin:0014", a)
	got := requireSuccess(t, body)
	if !reflect.DeepEqual(got, builtin[29]) || got["name"] != "🔥" || got["url"] != "/assets/stickers/builtin/14.webp" || got["thumbnail_url"] != "/assets/stickers/builtin/thumbnails/14.webp" {
		t.Fatalf("内置表情不一致：%v", got)
	}
	for _, id := range []string{"builtin:0014", "builtin:0014"} {
		_, body = postJSON(t, server, myStickers, map[string]any{"sticker_id": id}, a)
		requireSuccess(t, body)
	}
	for _, id := range []string{"builtin:0036", "builtin:2", "builtin:-001", uuid.NewString()} {
		resp, body := postJSON(t, server, myStickers, map[string]any{"sticker_id": id}, a)
		if resp.StatusCode != 400 && resp.StatusCode != 404 {
			t.Fatalf("无效 ID %q: %v", id, body)
		}
	}
	img := image.NewNRGBA(image.Rect(0, 0, 8, 8))
	img.Set(1, 1, color.White)
	var buf bytes.Buffer
	if err := nativewebp.EncodeAll(&buf, &nativewebp.Animation{Images: []image.Image{img, image.NewNRGBA(img.Bounds())}, Durations: []uint{60, 90}, Disposals: []uint{0, 0}}, nil); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name   string
		file   []byte
		status int
	}{
		{" ", buf.Bytes(), 400}, {strings.Repeat("好", 33), buf.Bytes(), 400}, {"过大", make([]byte, 512*1024+1), 413}, {"坏图", testWebPVP8X(32, 32), 400},
	} {
		status, body := uploadSticker(t, server, a, tc.name, tc.file)
		if status != tc.status {
			t.Fatalf("%s: %d, %v", tc.name, status, body)
		}
	}
	status, body := uploadSticker(t, server, a, "  点赞  ", buf.Bytes())
	if status != 201 {
		t.Fatalf("上传失败 %d: %v", status, body)
	}
	created := requireSuccess(t, body)
	id := created["id"].(string)
	path := "/mygod-public/stickers/" + id + ".webp"
	thumbPath := "/mygod-public/stickers/thumbnails/" + id + ".webp"
	if created["url"] != "https://assets.example.test"+path || created["name"] != "点赞" || created["thumbnail_url"] != "https://assets.example.test"+thumbPath {
		t.Fatal(created)
	}
	objects.mu.Lock()
	same := bytes.Equal(objects.objects[path], buf.Bytes())
	thumb := objects.objects[thumbPath]
	objects.mu.Unlock()
	if media.ValidateStickerWebP(thumb) != nil || bytes.Contains(thumb, []byte("ANMF")) {
		t.Fatal("没有写入静态首帧")
	}
	if !same {
		t.Fatal("原始动图未写入公开桶")
	}
	_, body = getJSON(t, server, myStickers, a)
	items := requireSuccess(t, body)["items"].([]any)
	if len(items) != 2 || !reflect.DeepEqual(items[0], created) || !reflect.DeepEqual(items[1], got) {
		t.Fatal(items)
	}
	_, body = getJSON(t, server, myStickers, b)
	if len(requireSuccess(t, body)["items"].([]any)) != 0 {
		t.Fatal("用户收藏未隔离")
	}
	_, body = getJSON(t, server, stickerDetails+id, b)
	if !reflect.DeepEqual(requireSuccess(t, body), created) {
		t.Fatal("登录用户无法访问详情")
	}
	_, body = postJSON(t, server, myStickers, map[string]any{"sticker_id": id}, b)
	requireSuccess(t, body)
	for range 2 {
		_, body = requestJSON(t, server, http.MethodDelete, myStickers+"/"+id, nil, a)
		requireSuccess(t, body)
	}
	_, body = getJSON(t, server, myStickers, b)
	if !reflect.DeepEqual(requireSuccess(t, body)["items"], []any{created}) {
		t.Fatal("删除影响其他收藏")
	}
	_, body = requestJSON(t, server, http.MethodDelete, myStickers+"/"+id, nil, b)
	requireSuccess(t, body)
	_, body = getJSON(t, server, stickerDetails+id, a)
	if !reflect.DeepEqual(requireSuccess(t, body), created) {
		t.Fatal("取消收藏后历史资源失效")
	}

	// 模拟上传已完成、资源行已写入、但收藏写入出错的情况。
	if err := db.Exec("CREATE TRIGGER fail_sticker BEFORE INSERT ON user_stickers BEGIN SELECT RAISE(ABORT, 'write failed'); END").Error; err != nil {
		t.Fatal(err)
	}
	if status, _ := uploadSticker(t, server, a, "写入失败", buf.Bytes()); status != 500 {
		t.Fatalf("收藏写入失败应返回 500，实际 %d", status)
	}
	objects.mu.Lock()
	defer objects.mu.Unlock()
	if len(objects.objects) != 2 || !bytes.Equal(objects.objects[path], buf.Bytes()) || !bytes.Equal(objects.objects[thumbPath], thumb) {
		t.Fatal("回滚后应只保留已入库的原表情与缩略图")
	}
}

func TestStickerAnimationPixelLimit(t *testing.T) {
	s3, objects := newFakeS3Server(t)
	defer s3.Close()
	server, db := newTemporaryFileTestRouter(t, s3.URL, "assets.example.test")
	defer server.Close()
	user := insertTestUser(t, db, "alice@example.com", "Alice", store.UserStatusActive, time.Now().UTC())
	cookie := loginAsUser(t, server, user.Email)

	// 只编码一次，复制完整帧块，保证文件大小、宽高均合规，仅累计帧面积不同。
	img := image.NewNRGBA(image.Rect(0, 0, 512, 512))
	var buf bytes.Buffer
	if err := nativewebp.EncodeAll(&buf, &nativewebp.Animation{
		Images: []image.Image{img}, Durations: []uint{80}, Disposals: []uint{0},
	}, nil); err != nil {
		t.Fatal(err)
	}
	pos := bytes.Index(buf.Bytes(), []byte("ANMF"))
	if pos < 0 {
		t.Fatal("测试动图没有帧")
	}
	animation := func(n int) []byte {
		data := append(bytes.Clone(buf.Bytes()[:pos]), bytes.Repeat(buf.Bytes()[pos:], n)...)
		binary.LittleEndian.PutUint32(data[4:8], uint32(len(data)-8))
		return data
	}
	if status, body := uploadSticker(t, server, cookie, "刚好达到上限", animation(128)); status != 201 {
		t.Fatalf("边界上传失败：%d %v", status, body)
	}
	status, body := uploadSticker(t, server, cookie, "超过上限", animation(129))
	if status != 413 {
		t.Fatalf("累计像素超限应返回 413：%d %v", status, body)
	}
	requireError(t, body, "sticker_animation_too_large")
	objects.mu.Lock()
	defer objects.mu.Unlock()
	if len(objects.objects) != 2 {
		t.Fatal("公开桶应只有合规动图及其缩略图")
	}
}

func TestStickerMessages(t *testing.T) {
	server, db := newTestRouter(t)
	defer server.Close()
	now := time.Now().UTC()
	alice := insertTestUser(t, db, "alice@example.com", "Alice", store.UserStatusActive, now)
	bob := insertTestUser(t, db, "bob@example.com", "Bob", store.UserStatusActive, now)
	cookie := loginAsUser(t, server, alice.Email)
	makeGroup := func(name string) store.Conversation {
		return insertTestConversation(t, db, testConversationInput{createdByUserID: alice.ID, kind: store.ConversationKindGroup, memberIDs: []string{alice.ID, bob.ID}, name: name, now: now})
	}
	source, target := makeGroup("源会话"), makeGroup("目标会话")
	bobCookie := loginAsUser(t, server, bob.Email)
	bobConn := dialClientWebSocket(t, server, bobCookie)
	defer bobConn.Close()
	readRealtimeEvent(t, bobConn) // system.ready
	_, body := getJSON(t, server, stickerDetails+"builtin:0002", cookie)
	if requireSuccess(t, body)["url"] != "/assets/stickers/builtin/2.webp" {
		t.Fatal(body)
	}
	custom := store.Sticker{ID: uuid.NewString(), Name: "大笑", ObjectKey: "stickers/test.webp"}
	if err := db.Create(&custom).Error; err != nil {
		t.Fatal(err)
	}
	path := "/api/client/conversations/" + source.ID + "/messages"
	for _, id := range []string{uuid.NewString(), "builtin:0036"} {
		resp, body := postJSON(t, server, path, map[string]any{"client_message_id": uuid.NewString(), "body": map[string]any{"type": "sticker", "sticker_id": id}}, cookie)
		if resp.StatusCode != 404 {
			t.Fatalf("不可发送的表情：%d %v", resp.StatusCode, body)
		}
	}
	var ids []string
	for _, tc := range []struct{ id, summary string }{{custom.ID, "[表情] 大笑"}, {"builtin:0002", "[表情] 🥳"}} {
		req := map[string]any{"client_message_id": uuid.NewString(), "body": map[string]any{"type": "sticker", "sticker_id": tc.id, "name": "伪造名称", "url": "无效地址"}}
		if len(ids) > 0 {
			req["reply_to_message_id"] = ids[0]
		}
		for _, status := range []int{201, 200} {
			resp, body := postJSON(t, server, path, req, cookie)
			if resp.StatusCode != status {
				t.Fatalf("发送状态：%d %v", resp.StatusCode, body)
			}
			message := requireSuccess(t, body)["message"].(map[string]any)
			if message["summary"] != tc.summary {
				t.Fatalf("回执表情摘要：%v", message)
			}
			if !reflect.DeepEqual(message["body"], map[string]any{"type": "sticker", "sticker_id": tc.id}) {
				t.Fatalf("消息正文：%v", message)
			}
			if status == 201 {
				ids = append(ids, message["id"].(string))
				if pushed := readMessageCreatedEvent(t, bobConn); pushed["summary"] != tc.summary {
					t.Fatalf("实时表情摘要：%v", pushed)
				}
			} else if message["id"] != ids[len(ids)-1] {
				t.Fatal("重试创建了新消息")
			}
			if len(ids) > 1 && message["reply_to"].(map[string]any)["summary"] != "[表情] 大笑" {
				t.Fatal("引用摘要错误")
			}
		}
		var stored store.Message
		if err := db.First(&stored, "id = ?", ids[len(ids)-1]).Error; err != nil || stored.Summary != tc.summary {
			t.Fatalf("消息摘要：%q %v", stored.Summary, err)
		}
	}
	for _, mode := range []string{forwardMessageModeMerged, forwardMessageModeSeparate} {
		_, body := postJSON(t, server, path+"/forward", map[string]any{"mode": mode, "client_forward_id": uuid.NewString(), "message_ids": ids, "target_conversation_ids": []string{target.ID}}, cookie)
		if requireSuccess(t, body)["failed_count"] != float64(0) {
			t.Fatal(body)
		}
	}
	var forwarded []store.Message
	if err := db.Where("conversation_id = ?", target.ID).Order("seq").Find(&forwarded).Error; err != nil || len(forwarded) != 3 {
		t.Fatalf("转发条数：%d %v", len(forwarded), err)
	}
	var bundle forwardBundleMessageBody
	if err := json.Unmarshal(forwarded[0].Body, &bundle); err != nil || len(bundle.Items) != 2 {
		t.Fatalf("合并转发：%s %v", forwarded[0].Body, err)
	}
	for i, want := range []string{"[表情] 大笑", "[表情] 🥳"} {
		if forwarded[i+1].Summary != want || bundle.Items[i].Summary != want {
			t.Fatalf("第 %d 条转发摘要错误", i)
		}
	}
	_, body = postJSON(t, server, path+"/"+ids[0]+"/revoke", nil, cookie)
	revoked := requireSuccess(t, body)["message"].(map[string]any)
	if revoked["summary"] != nil {
		t.Fatalf("撤回回执泄露表情名称：%v", revoked)
	}
	_, body = getJSON(t, server, path, bobCookie)
	seen := map[string]any{}
	for _, row := range requireSuccess(t, body)["messages"].([]any) {
		m := row.(map[string]any)
		seen[m["id"].(string)] = m["summary"]
	}
	if old, ok := seen[ids[0]]; !ok || old != nil || seen[ids[1]] != "[表情] 🥳" {
		t.Fatalf("历史表情摘要：%v", seen)
	}
}
