package httpserver

import (
	"encoding/json"
	"net/http"
	"net/http/pprof"
	"os"
	"strconv"
	"testing"
	"time"

	"app/internal/store"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
)

// Opt-in loopback fixture for tests/browser/rtc.html. It uses the real RTC API,
// workers and signaling gateway against an isolated SFU. Never enable on a
// deployed server; this endpoint exists only in the Go test binary.

func runRTCBrowserFixture(t *testing.T, f *rtcMediaFixture, path string) {
	now := time.Now().UTC()
	direct := store.Conversation{ID: uuid.NewString(), Name: "RTC browser direct", Kind: "direct", Status: "active", PostingPolicy: "open", CreatedByUserID: f.users[0].ID, CreatedAt: now, UpdatedAt: now}
	if err := f.db.Create(&direct).Error; err != nil {
		t.Fatal(err)
	}
	for _, user := range f.users {
		if err := f.db.Create(&store.ConversationMember{ConversationID: direct.ID, MemberType: "user", MemberID: user.ID, Role: "member", JoinedAt: now}).Error; err != nil {
			t.Fatal(err)
		}
	}
	members := 2
	if raw := os.Getenv("LIVEKIT_BROWSER_MEMBERS"); raw != "" {
		var err error
		members, err = strconv.Atoi(raw)
		if err != nil || members < 2 || members > 100 {
			t.Fatal("LIVEKIT_BROWSER_MEMBERS must be between 2 and 100")
		}
	}
	for len(f.users) < members {
		index := len(f.users)
		user := store.User{ID: uuid.NewString(), Email: "browser-" + strconv.Itoa(index) + "@test.invalid", Name: "Member " + strconv.Itoa(index), Avatar: store.DefaultUserAvatar, PasswordHash: f.users[0].PasswordHash, Status: "active", CreatedAt: now, UpdatedAt: now}
		if err := f.db.Create(&user).Error; err != nil {
			t.Fatal(err)
		}
		if err := f.db.Create(&store.ConversationMember{ConversationID: f.conversation.ID, MemberType: "user", MemberID: user.ID, Role: "member", JoinedAt: now}).Error; err != nil {
			t.Fatal(err)
		}
		f.users = append(f.users, user)
		loginServer := *f.server
		loginServer.URL = "https://" + f.server.Listener.Addr().String()
		f.cookies = append(f.cookies, loginRTCTestUser(t, &loginServer, user.Email))
	}
	done := make(chan struct{}, 1)
	router := f.server.Config.Handler.(*echo.Echo)
	if os.Getenv("LIVEKIT_BROWSER_PROFILE") == "true" && os.Getenv("LIVEKIT_BROWSER_BOT_PROCESS") != "separate" {
		// Opt-in, test-binary-only route on the isolated fixture listener.
		router.GET("/__rtc-test/cpu-profile", echo.WrapHandler(http.HandlerFunc(pprof.Profile)))
		router.GET("/__rtc-test/heap", echo.WrapHandler(pprof.Handler("heap")))
		router.GET("/__rtc-test/goroutine", echo.WrapHandler(pprof.Handler("goroutine")))
	}
	if mediaDir := os.Getenv("LIVEKIT_BROWSER_BOT_MEDIA_DIR"); mediaDir != "" {
		registerRTCBotFixture(t, f, router, mediaDir)
	}
	router.GET("/__rtc-test/bootstrap", func(c echo.Context) error {
		index := 0
		name := c.QueryParam("user")
		if name == "bob" {
			index = 1
		} else if name != "" && name != "alice" {
			var err error
			index, err = strconv.Atoi(name)
			if err != nil || index < 2 || index >= len(f.users) {
				return c.NoContent(http.StatusBadRequest)
			}
		}
		cookie := *f.cookies[index]
		cookie.Secure = false
		cookie.Domain = ""
		cookie.Path = "/"
		c.SetCookie(&cookie)
		caller, err := f.nativeClient(index, "browser-fixture")
		if err != nil {
			return err
		}
		return c.JSON(http.StatusOK, map[string]any{"meetingUrl": f.meetingURL, "meetingToken": caller.token, "meetingDevice": "browser-fixture", "userId": f.users[index].ID, "peerId": f.users[(index+1)%len(f.users)].ID, "groupId": f.conversation.ID, "directId": direct.ID, "name": f.users[index].Name})
	})
	router.POST("/__rtc-test/stop", func(c echo.Context) error {
		select {
		case done <- struct{}{}:
		default:
		}
		return c.NoContent(204)
	})
	router.GET("/__rtc-test/rtc-status", func(c echo.Context) error {
		var leases, rooms int64
		db, leaseTable := f.remoteDB, "rtc_principal_leases"
		if err := db.Table(leaseTable).Count(&leases).Error; err != nil {
			return err
		}
		if err := db.Table("rtc_rooms").Where("status <> 'closed' OR cleanup_status <> 'succeeded'").Count(&rooms).Error; err != nil {
			return err
		}
		return c.JSON(http.StatusOK, map[string]int64{"active_leases": leases, "unconfirmed_rooms": rooms})
	})
	raw, _ := json.Marshal(map[string]string{"url": f.server.URL})
	if err := os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Remove(path) })
	select {
	case <-done:
	case <-time.After(24 * time.Hour):
		t.Fatal("browser fixture timed out")
	}
}
