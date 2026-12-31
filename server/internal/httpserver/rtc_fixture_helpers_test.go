package httpserver

import (
	"app/internal/store"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// Test-only clients use the real service integration. The database handle below
// inspects the independent service for cleanup assertions, never local RTC state.
type rtcMediaFixture struct {
	db, remoteDB  *gorm.DB
	meetingURL    string
	nativeMu      sync.Mutex
	nativeClients map[string]*rtcNativeCaller
	server        *httptest.Server
	livekitURL    string
	caFile        string
	ctx           context.Context
	users         []store.User
	conversation  store.Conversation
	cookies       []*http.Cookie
	request       func(int, string, map[string]any) map[string]any
	patch         func(int, string, map[string]any) map[string]any
}

func loginRTCTestUser(t *testing.T, server *httptest.Server, email string) *http.Cookie {
	t.Helper()
	response, body := postJSONWithClient(t, server.Client(), server, "/api/client/auth/login", map[string]any{"email": email, "password": "test-password"})
	if response.StatusCode != 200 {
		t.Fatalf("fixture user login: %d", response.StatusCode)
	}
	requireSuccess(t, body)
	cookie := findCookieNamed(t, response, "user_session")
	if cookie.Value == "" || !cookie.HttpOnly || cookie.Secure != strings.HasPrefix(server.URL, "https:") {
		t.Fatal("incorrect fixture login cookie")
	}
	return cookie
}
func waitRTC(t *testing.T, timeout time.Duration, check func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if check() {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("RTC state deadline exceeded")
}

// Native fixtures authenticate exactly as the application: issuer bootstrap,
// OIDC code+PKCE exchange at Meet, then Meet-owned bearer credentials.
type rtcNativeCaller struct {
	client                *http.Client
	origin, token, device string
}

func (f *rtcMediaFixture) nativeClient(user int, device string) (*rtcNativeCaller, error) {
	f.nativeMu.Lock()
	defer f.nativeMu.Unlock()
	if f.nativeClients == nil {
		f.nativeClients = map[string]*rtcNativeCaller{}
	}
	key := fmt.Sprintf("%d:%s", user, device)
	if client := f.nativeClients[key]; client != nil {
		return client, nil
	}
	client := f.server.Client()
	request := func(address string, body any, token string, form bool) (map[string]any, error) {
		var raw []byte
		content := "application/json"
		if form {
			raw = []byte(body.(url.Values).Encode())
			content = "application/x-www-form-urlencoded"
		} else {
			raw, _ = json.Marshal(body)
		}
		req, err := http.NewRequestWithContext(f.ctx, "POST", address, bytes.NewReader(raw))
		if err != nil {
			return nil, err
		}
		req.Header.Set("Content-Type", content)
		req.Header.Set("X-RTC-Device-ID", device)
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		res, err := client.Do(req)
		if err != nil {
			return nil, err
		}
		defer res.Body.Close()
		var result map[string]any
		if err := json.NewDecoder(res.Body).Decode(&result); err != nil {
			return nil, err
		}
		if res.StatusCode != 200 {
			return nil, fmt.Errorf("native fixture login %s: HTTP %d %v", req.URL.Path, res.StatusCode, result)
		}
		return result, nil
	}
	verifier := strings.Repeat("fixture-verifier-", 5)
	digest := sha256.Sum256([]byte(verifier))
	login, err := request(f.meetingURL+"/api/v1/native/login", map[string]string{"challenge": base64.RawURLEncoding.EncodeToString(digest[:])}, "", false)
	if err != nil {
		return nil, err
	}
	bootstrap, err := request(f.server.URL+"/api/client/auth/oidc-bootstrap", map[string]any{"authorize_url": login["authorize_url"], "view_transaction": login["transaction"]}, f.cookies[user].Value, false)
	if err != nil {
		return nil, err
	}
	grant, err := request(f.server.URL+"/oidc/native-code", url.Values{"code": {bootstrap["code"].(string)}, "view_transaction": {login["transaction"].(string)}}, "", true)
	if err != nil {
		return nil, err
	}
	session, err := request(f.meetingURL+"/api/v1/native/session", map[string]any{"transaction": login["transaction"], "verifier": verifier, "code": grant["code"], "state": grant["state"]}, "", false)
	if err != nil {
		return nil, err
	}
	result := &rtcNativeCaller{client: client, origin: f.meetingURL, token: session["token"].(string), device: device}
	f.nativeClients[key] = result
	return result, nil
}
func (c *rtcNativeCaller) request(ctx context.Context, method, path string, body map[string]any) (map[string]any, error) {
	target := strings.Replace(path, "/sessions", "/api/v1/meetings", 1)
	target = strings.Replace(target, "/invitations/", "/api/v1/invitations/", 1)
	if path == "/preferences" {
		target = "/api/v1/preferences"
	}
	if path == "/capabilities" {
		target = "/api/v1/capabilities"
	}
	if strings.HasSuffix(target, "/invitations") {
		target = strings.TrimSuffix(target, "/invitations") + "/invite"
	}
	command := map[string]any{}
	for key, value := range body {
		if key == "user_ids" {
			key = "principal_ids"
		}
		command[key] = value
	}
	var raw []byte
	if body != nil {
		raw, _ = json.Marshal(command)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.origin+target, bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("X-RTC-Device-ID", c.device)
	req.Header.Set("Idempotency-Key", uuid.Must(uuid.NewV7()).String())
	res, err := c.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	var result map[string]any
	if err := json.NewDecoder(res.Body).Decode(&result); err != nil {
		return nil, err
	}
	if res.StatusCode != 200 {
		return nil, fmt.Errorf("native fixture %s: HTTP %d %v", target, res.StatusCode, result)
	}
	return result, nil
}
