package externalauth

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"net/url"
	"testing"
	"time"

	"app/internal/store"
)

func TestDesktopBrowserLogin(t *testing.T) {
	db := openExternalAuthTestDB(t)
	provider := externalAuthTestProvider(t, db)
	clock := time.Now().UTC()
	ctx := context.Background()
	svc := NewService(Dependencies{DB: db, Providers: externalAuthProviderStub{provider: provider}, Now: func() time.Time { return clock }, OAuth: &externalAuthOAuthStub{profile: Profile{ExternalUserID: "browser-user", Email: "browser@example.test", Name: "浏览器测试"}}})
	verifier, _ := generateRandomValueDefault(32)
	state, _ := generateRandomValueDefault(32)
	digest := sha256.Sum256([]byte(verifier))
	desktop := DesktopLogin{Port: 52123, State: state, Challenge: base64.RawURLEncoding.EncodeToString(digest[:])}
	for _, bad := range []DesktopLogin{{Port: 80, State: state, Challenge: desktop.Challenge}, {Port: 65536, State: state, Challenge: desktop.Challenge}, {Port: 52123, State: "bad", Challenge: desktop.Challenge}, {Port: 52123, State: state, Challenge: "bad"}} {
		if _, err := svc.Start(ctx, StartCommand{ProviderKey: provider.Key, Desktop: &bad}); ErrorCodeOf(err) != CodeInvalidRequest {
			t.Fatal("未拒绝无效回调参数")
		}
	}
	if _, err := svc.Start(ctx, StartCommand{ProviderKey: provider.Key, Redirect: "http://127.0.0.1:52123/oauth/callback"}); ErrorCodeOf(err) != CodeInvalidRequest {
		t.Fatal("普通网页登录不能指定外部地址")
	}
	grant := func(denied bool) string {
		t.Helper()
		start, err := svc.Start(ctx, StartCommand{ProviderKey: provider.Key, Desktop: &desktop})
		if err != nil {
			t.Fatal(err)
		}
		in := FinishCommand{ProviderKey: provider.Key, Code: "upstream", State: start.State, Denied: denied}
		if _, err := svc.Finish(ctx, in); err == nil {
			t.Fatal("缺少授权状态 Cookie 仍接受回调")
		}
		in.CookieState = start.State
		result, err := svc.Finish(ctx, in)
		if err != nil {
			t.Fatal(err)
		}
		if !result.Desktop || result.Session.Token != "" {
			t.Fatal("浏览器不能收到登录凭据")
		}
		callback, err := url.Parse(result.RedirectPath)
		if err != nil || callback.Scheme != "http" || callback.Host != "127.0.0.1:52123" || callback.Path != "/oauth/callback" || callback.Query().Get("state") != state || len(callback.Query()) != 2 {
			t.Fatal("错误回调目标")
		}
		if _, err := svc.Finish(ctx, in); err == nil {
			t.Fatal("上游回调不能重放")
		}
		code := callback.Query().Get("code")
		if denied {
			if code != "" || callback.Query().Get("error") != "access_denied" {
				t.Fatal("取消授权不应签发授权码")
			}
		} else if !desktopValue(code) {
			t.Fatal("缺少授权码")
		}
		return code
	}
	grant(true)
	cmd := DesktopRedemption{ProviderKey: provider.Key, Code: grant(false), Verifier: state}
	if _, err := svc.RedeemDesktop(ctx, cmd); ErrorCodeOf(err) != CodeInvalidCredentials {
		t.Fatal("错误的校验值不得兑换")
	}
	var count int64
	if err := db.Model(&store.UserSession{}).Count(&count).Error; err != nil || count != 0 {
		t.Fatal("兑换之前不应创建会话")
	}
	cmd.Verifier = verifier
	session, err := svc.RedeemDesktop(ctx, cmd)
	if err != nil || session.Token == "" || session.Token == cmd.Code || !session.ExpiresAt.Equal(clock.Add(time.Minute)) {
		t.Fatal("会话凭据或有效期错误", err)
	}
	if _, err := svc.RedeemDesktop(ctx, cmd); ErrorCodeOf(err) != CodeInvalidCredentials {
		t.Fatal("重复兑换")
	}
	cmd.Code = grant(false)
	clock = clock.Add(time.Minute)
	if _, err := svc.RedeemDesktop(ctx, cmd); ErrorCodeOf(err) != CodeInvalidCredentials {
		t.Fatal("过期授权码仍可兑换")
	}
}
