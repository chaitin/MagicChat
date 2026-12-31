package externalauth

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"net/url"
	"strconv"
	"time"

	"app/internal/auth"
	"app/internal/store"
	"gorm.io/gorm/clause"
)

// 桌面与浏览器之间使用独立的 PKCE S256，不能复用上游提供方的 state 或 verifier。
type DesktopLogin struct {
	Port      int
	State     string
	Challenge string
}

type DesktopRedemption struct {
	ProviderKey string
	Code        string
	Verifier    string
	UserAgent   string
	IP          string
}

func desktopValue(s string) bool {
	if len(s) != 43 {
		return false
	}
	value, err := base64.RawURLEncoding.Strict().DecodeString(s)
	return err == nil && len(value) == 32
}

func (d DesktopLogin) callback() (string, error) {
	if d.Port < 1024 || d.Port > 65535 || !desktopValue(d.State) || !desktopValue(d.Challenge) {
		return "", newError(CodeInvalidRequest, "桌面授权参数错误", nil)
	}
	// 绝不接受客户端指定的回调主机、路径或协议。
	return "http://127.0.0.1:" + strconv.Itoa(d.Port) + "/oauth/callback?state=" + d.State, nil
}

func desktopReturn(state store.ThirdPartyLoginState, code string, denied bool) (FinishResult, error) {
	dest, err := url.Parse(state.RedirectPath)
	if err != nil {
		return FinishResult{}, internalError(err)
	}
	port, _ := strconv.Atoi(dest.Port())
	request := DesktopLogin{Port: port, State: dest.Query().Get("state"), Challenge: state.DesktopChallenge}
	expected, err := request.callback()
	if err != nil || expected != state.RedirectPath {
		return FinishResult{}, newError(CodeInvalidRequest, "桌面登录回调不匹配", nil)
	}
	switch {
	case code != "":
		dest.RawQuery += "&code=" + code
	case denied:
		dest.RawQuery += "&error=access_denied"
	default:
		dest.RawQuery += "&error=login_failed"
	}
	return FinishResult{Desktop: true, RedirectPath: dest.String()}, nil
}

func (s *Service) issueDesktopCode(ctx context.Context, state store.ThirdPartyLoginState, userID string) (FinishResult, error) {
	code, err := s.generateRandomValue(32)
	if err != nil {
		return FinishResult{}, internalError(err)
	}
	now := s.now().UTC()
	expiry := now.Add(time.Minute)
	if state.ExpiresAt.Before(expiry) {
		expiry = state.ExpiresAt
	}
	result := s.db.WithContext(ctx).Model(&store.ThirdPartyLoginState{}).
		Where("state_hash = ? AND consumed_at IS NOT NULL AND desktop_code_hash IS NULL AND expires_at > ?", state.StateHash, now).
		Updates(map[string]any{"desktop_user_id": userID, "desktop_code_hash": auth.HashSessionToken(code), "expires_at": expiry})
	if result.Error != nil {
		return FinishResult{}, internalError(result.Error)
	}
	if result.RowsAffected != 1 {
		return desktopReturn(state, "", false)
	}
	return desktopReturn(state, code, false)
}

func (s *Service) RedeemDesktop(ctx context.Context, cmd DesktopRedemption) (SessionCredential, error) {
	invalid := newError(CodeInvalidCredentials, "授权码无效或已过期，请重新登录", nil)
	if !desktopValue(cmd.Code) || !desktopValue(cmd.Verifier) {
		return SessionCredential{}, invalid
	}
	provider, err := s.enabledProvider(ctx, cmd.ProviderKey)
	if err != nil {
		return SessionCredential{}, err
	}
	digest := sha256.Sum256([]byte(cmd.Verifier))
	challenge := base64.RawURLEncoding.EncodeToString(digest[:])
	// 只消费同时匹配提供方、授权码和客户端校验值的记录。并发请求最多有一笔成功。
	var state store.ThirdPartyLoginState
	consumed := s.db.WithContext(ctx).Clauses(clause.Returning{}).
		Where("provider_id = ? AND desktop_code_hash = ? AND desktop_challenge = ? AND desktop_user_id IS NOT NULL AND consumed_at IS NOT NULL AND expires_at > ?", provider.ID, auth.HashSessionToken(cmd.Code), challenge, s.now().UTC()).
		Delete(&state)
	if consumed.Error != nil {
		return SessionCredential{}, internalError(consumed.Error)
	}
	if consumed.RowsAffected != 1 || state.DesktopUserID == nil {
		return SessionCredential{}, invalid
	}
	// 短时凭据只经原生 POST 响应返回，仍由 SDK 走既有 /auth/native/exchange 和 /me。
	session, err := s.createSession(ctx, *state.DesktopUserID, cmd.UserAgent, cmd.IP, true, min(s.sessionTTL, time.Minute))
	if err != nil {
		return SessionCredential{}, internalError(err)
	}
	return session, nil
}
