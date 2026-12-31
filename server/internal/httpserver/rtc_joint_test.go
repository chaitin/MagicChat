package httpserver

// This opt-in test runs the actual MagicMeet executable against MagicChat's
// production router. Each service has its own PostgreSQL schema; no mock OP,
// relation authority, event receiver or RTC command handler is involved.
import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"app/internal/application/oidcprovider"
	"app/internal/auth"
	"app/internal/config"
	"app/internal/store"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
	"gorm.io/gorm"
)

func jointDatabase(t *testing.T, label string) (*gorm.DB, string) {
	t.Helper()
	dsn := os.Getenv("POSTGRES_TEST_DSN")
	base, err := store.OpenPostgres(dsn)
	if err != nil {
		t.Fatal(err)
	}
	schema := "joint_" + label + "_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if err := base.Exec("CREATE SCHEMA " + schema).Error; err != nil {
		t.Fatal(err)
	}
	u, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	q.Set("search_path", schema)
	u.RawQuery = q.Encode()
	db, err := store.OpenPostgres(u.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		p, _ := db.DB()
		_ = p.Close()
		_ = base.Exec("DROP SCHEMA " + schema + " CASCADE").Error
		p, _ = base.DB()
		_ = p.Close()
	})
	return db, u.String()
}

func jointListener(t *testing.T) net.Listener {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	return l
}
func jointAddress(t *testing.T) string {
	l := jointListener(t)
	addr := l.Addr().String()
	_ = l.Close()
	return addr
}

func jointCertificates(t *testing.T, dir string) *tls.Config {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	// A full audio/video soak takes more than two hours. Keep the isolated
	// certificate valid for the entire test timeout, including setup/cleanup.
	ca := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "isolated joint test CA"}, NotBefore: now.Add(-time.Minute), NotAfter: now.Add(6 * time.Hour), IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign}
	der, err := x509.CreateCertificate(rand.Reader, ca, ca, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	// Use the encoded CA's generated SubjectKeyId when signing leaves so
	// strict TLS clients also receive a valid AuthorityKeyId.
	ca, err = x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	write := func(name string, data []byte) {
		if err := os.WriteFile(filepath.Join(dir, name), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	caPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	write("ca.pem", caPEM)
	var public tls.Certificate
	for i, name := range []string{"chat", "meet"} {
		k, err := rsa.GenerateKey(rand.Reader, 2048)
		if err != nil {
			t.Fatal(err)
		}
		uri, _ := url.Parse("spiffe://magic" + name + "/rtc")
		cert := &x509.Certificate{SerialNumber: big.NewInt(int64(i + 2)), Subject: pkix.Name{CommonName: name}, NotBefore: now.Add(-time.Minute), NotAfter: now.Add(6 * time.Hour), DNSNames: []string{"localhost", "chat.localtest.me", "meet.localtest.me"}, IPAddresses: []net.IP{net.ParseIP("127.0.0.1")}, URIs: []*url.URL{uri}, KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth, x509.ExtKeyUsageClientAuth}}
		d, err := x509.CreateCertificate(rand.Reader, cert, ca, &k.PublicKey, key)
		if err != nil {
			t.Fatal(err)
		}
		c := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: d})
		p := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(k)})
		write(name+".pem", c)
		write(name+".key", p)
		public, err = tls.X509KeyPair(c, p)
		if err != nil {
			t.Fatal(err)
		}
	}
	roots := x509.NewCertPool()
	roots.AppendCertsFromPEM(caPEM)
	return &tls.Config{Certificates: []tls.Certificate{public}, RootCAs: roots, MinVersion: tls.VersionTLS12}
}

func TestRTCJointServices(t *testing.T) {
	binary := os.Getenv("MAGICMEET_TEST_BINARY")
	if binary == "" || os.Getenv("POSTGRES_TEST_DSN") == "" || os.Getenv("LIVEKIT_TEST_URL") == "" {
		t.Skip("requires MAGICMEET_TEST_BINARY, POSTGRES_TEST_DSN and LIVEKIT_TEST_URL")
	}
	dir := t.TempDir()
	tlsConfig := jointCertificates(t, dir)
	// The OP's real Back-Channel Logout worker uses the platform HTTP transport.
	// Add only this test CA, retaining certificate and hostname verification.
	previousTransport := http.DefaultTransport
	trustedTransport := http.DefaultTransport.(*http.Transport).Clone()
	trustedTransport.TLSClientConfig = &tls.Config{RootCAs: tlsConfig.RootCAs, MinVersion: tls.VersionTLS12}
	http.DefaultTransport = trustedTransport
	t.Cleanup(func() { http.DefaultTransport = previousTransport; trustedTransport.CloseIdleConnections() })
	chatDB, _ := jointDatabase(t, "chat")
	chatPool, _ := chatDB.DB()
	chatPool.SetMaxOpenConns(12)
	chatPool.SetMaxIdleConns(6)
	meetDB, meetDSN := jointDatabase(t, "meet")
	if err := store.RunGooseMigrations(chatDB, "postgres", "../../migrations"); err != nil {
		t.Fatal(err)
	}
	if err := store.EnsureMessagePartitionWindow(context.Background(), chatDB, time.Now().UTC()); err != nil {
		t.Fatal(err)
	}
	if err := store.MaintainEventPartitions(context.Background(), chatDB, config.ConversationEventsConfig{}, time.Now().UTC()); err != nil {
		t.Fatal(err)
	}
	chatListener := jointListener(t)
	var err error
	if os.Getenv("MAGICMEET_JOINT_MOBILE") != "" {
		_ = chatListener.Close()
		chatListener, err = net.Listen("tcp", "127.0.0.1:17490")
		if err != nil {
			t.Fatal(err)
		}
	}
	chatPort := chatListener.Addr().(*net.TCPAddr).Port
	chatOrigin := "https://" + chatListener.Addr().String()
	chatHostname := "127.0.0.1"
	if os.Getenv("MAGICMEET_JOINT_SAME_SITE") == "1" {
		chatHostname = "chat.localtest.me"
		chatOrigin = "https://" + net.JoinHostPort(chatHostname, strconv.Itoa(chatPort))
	}
	meetHTTP := jointAddress(t)
	meetOperations := jointAddress(t)

	target, _ := url.Parse("http://" + meetHTTP)
	front := httptest.NewUnstartedServer(httputil.NewSingleHostReverseProxy(target))
	if os.Getenv("MAGICMEET_JOINT_MOBILE") != "" {
		_ = front.Listener.Close()
		front.Listener, err = net.Listen("tcp", "127.0.0.1:17491")
		if err != nil {
			t.Fatal(err)
		}
	}
	front.TLS = tlsConfig.Clone()
	if os.Getenv("MAGICMEET_JOINT_MOBILE") != "" {
		forward := front.Config.Handler
		front.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if strings.HasPrefix(r.URL.Path, "/rtc") {
				t.Logf("native SDK signaling path=%s origin=%q", r.URL.Path, r.Header.Get("Origin"))
			}
			forward.ServeHTTP(w, r)
		})
	}
	front.StartTLS()
	t.Cleanup(front.Close)
	// Separate browser hostnames prevent a host-only Chat cookie being sent to Meet.
	meetOrigin := strings.Replace(front.URL, "127.0.0.1", "localhost", 1)
	if os.Getenv("MAGICMEET_JOINT_SAME_SITE") == "1" {
		meetOrigin = strings.Replace(front.URL, "127.0.0.1", "meet.localtest.me", 1)
	}
	if address := os.Getenv("MAGICMEET_TEST_WEBHOOK_LISTEN"); address != "" {
		listener, err := net.Listen("tcp", address)
		if err != nil {
			t.Fatal(err)
		}
		u, _ := url.Parse(meetOrigin)
		proxy := httputil.NewSingleHostReverseProxy(u)
		proxy.Transport = &http.Transport{TLSClientConfig: &tls.Config{RootCAs: tlsConfig.RootCAs, MinVersion: tls.VersionTLS12}}
		mux := http.NewServeMux()
		mux.Handle("POST /livekit/webhook", proxy)
		server := &http.Server{Handler: mux, ReadHeaderTimeout: 3 * time.Second}
		go func() { _ = server.Serve(listener) }()
		t.Cleanup(func() { _ = server.Close() })
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	cfg := config.Config{Server: config.ServerConfig{PublicHostname: chatHostname, ClientHTTPSPort: uint16(chatPort), AdminHTTPSPort: uint16(chatPort)}, Admin: config.AdminConfig{Password: "joint-admin"}, Apps: config.AppsConfig{AIAssistantSecret: "joint-test"}, RTC: config.RTCConfig{Enabled: true}, MagicMeet: config.MagicMeetConfig{Enabled: true, PublicURL: meetOrigin}}
	manager := oidcprovider.NewManager(chatDB, chatOrigin)
	state, err := manager.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	state, err = manager.SaveClient(ctx, state.Version, config.OIDCClient{ID: "magicmeet-joint", RedirectURIs: []string{meetOrigin + "/auth/callback"}, BackchannelLogoutURI: meetOrigin + "/oidc/backchannel-logout", Scopes: []string{"openid", "profile", "directory.users.read", "directory.groups.read", "messages.notifications.send"}, ServiceScopes: []string{"identity.sessions.check", "directory.memberships.check", "directory.relationships.check", "notifications.events.send"}}, true)
	if err != nil {
		t.Fatal(err)
	}
	if state.ClientSecret == "" {
		t.Fatal("identity provider did not issue a client secret")
	}
	if err := os.WriteFile(filepath.Join(dir, "oidc-client-secret"), []byte(state.ClientSecret), 0600); err != nil {
		t.Fatal(err)
	}
	state, err = manager.SetEnabled(ctx, state.Version, true)
	if err != nil {
		t.Fatal(err)
	}
	router, flush := NewRouterWithTaskReminderWorker(ctx, chatDB, cfg)
	var identityUnavailable atomic.Bool
	router.Pre(func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			if identityUnavailable.Load() && c.Request().URL.Path == "/integrations/v1/sessions/check" {
				return c.JSON(http.StatusServiceUnavailable, map[string]string{"error": "isolated_identity_outage"})
			}
			return next(c)
		}
	})
	if web := os.Getenv("MAGICCHAT_TEST_WEB"); web != "" {
		router.Static("/assets", filepath.Join(web, "assets"))
		router.Static("/sdk", filepath.Join(web, "sdk"))
		for _, route := range []string{"/login", "/init", "/chat", "/chat/*", "/contacts", "/projects", "/documents"} {
			router.File(route, filepath.Join(web, "index.html"))
		}
	}
	t.Cleanup(func() { cancel(); _ = flush(context.Background()) })
	chat := httptest.NewUnstartedServer(router)
	chat.Listener = chatListener
	chat.TLS = tlsConfig.Clone()
	chat.StartTLS()
	t.Cleanup(chat.Close)
	now := time.Now().UTC()
	alice := insertTestUser(t, chatDB, "alice@joint.invalid", "Alice", "active", now)
	bob := insertTestUser(t, chatDB, "bob@joint.invalid", "Bob", "active", now)
	group := store.Conversation{ID: uuid.NewString(), Name: "Joint group", Kind: "group", Status: "active", PostingPolicy: "open", CreatedByUserID: alice.ID, CreatedAt: now, UpdatedAt: now}
	if err := chatDB.Create(&group).Error; err != nil {
		t.Fatal(err)
	}
	for _, u := range []store.User{alice, bob} {
		role := "member"
		if u.ID == alice.ID {
			role = "owner"
		}
		if err := chatDB.Create(&store.ConversationMember{ConversationID: group.ID, MemberType: "user", MemberID: u.ID, Role: role, JoinedAt: now}).Error; err != nil {
			t.Fatal(err)
		}
	}

	meetLogPath := filepath.Join(dir, "meet.log")
	if path := os.Getenv("MAGICMEET_DIAGNOSTIC_LOG"); path != "" {
		meetLogPath = path
	}
	logFile, err := os.OpenFile(meetLogPath, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0600)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = logFile.Close() })
	t.Cleanup(func() {
		if !t.Failed() {
			return
		}
		raw, _ := os.ReadFile(logFile.Name())
		if len(raw) > 12000 {
			raw = raw[len(raw)-12000:]
		}
		t.Logf("Meet service diagnostic tail: %s", raw)
		var states []struct {
			Status     string
			LeftReason string
			Count      int64
		}
		if meetDB.Table("rtc_connections").Select("status,left_reason,count(*) as count").Group("status,left_reason").Scan(&states).Error == nil {
			t.Logf("Meet connection outcomes: %+v", states)
		}
	})
	command := exec.Command(binary)
	command.Stdout = logFile
	command.Stderr = logFile
	vars := map[string]string{"DATABASE_URL": meetDSN, "MEET_ORIGIN": meetOrigin, "MEET_LISTEN": meetHTTP, "MEET_OPERATIONS_LISTEN": meetOperations, "MAGICCHAT_ISSUER": chatOrigin, "MAGICCHAT_CLIENT_ID": "magicmeet-joint", "MAGICCHAT_CLIENT_GENERATION": strconv.FormatInt(state.Clients[0].Generation, 10), "MAGICCHAT_CLIENT_SECRET_FILE": filepath.Join(dir, "oidc-client-secret"), "OIDC_CA_FILE": filepath.Join(dir, "ca.pem"), "MEET_ENCRYPTION_KEY": strings.Repeat("12", 32), "MEET_ENCRYPTION_KEY_ID": "joint", "MEET_CSRF_KEY": strings.Repeat("34", 32), "MEET_MEDIA_ORIGINS": meetOrigin + "," + chatOrigin, "RTC_ENABLED": "true", "RTC_CAPACITY_VERIFIED": "true", "RTC_MAX_ROOMS": "10", "RTC_MAX_SEATS": "100", "RTC_MAX_ADMISSIONS": "100", "RTC_MAX_INVITATIONS": "100", "RTC_MAX_NOTIFICATION_DELIVERIES": "1000", "RTC_CREDENTIAL_KEY": strings.Repeat("56", 32), "LIVEKIT_URL": "wss" + strings.TrimPrefix(meetOrigin, "https"), "LIVEKIT_INTERNAL_URL": os.Getenv("LIVEKIT_TEST_URL"), "LIVEKIT_API_KEY": os.Getenv("LIVEKIT_TEST_API_KEY"), "LIVEKIT_API_SECRET": os.Getenv("LIVEKIT_TEST_API_SECRET")}
	// Inherit executable/system settings, but explicitly replace test configuration.
	if static := os.Getenv("MAGICMEET_TEST_WEB"); static != "" {
		vars["MEET_STATIC_DIR"] = static
	}
	for _, e := range os.Environ() {
		k, _, _ := strings.Cut(e, "=")
		if _, ok := vars[k]; !ok {
			command.Env = append(command.Env, e)
		}
	}
	for k, v := range vars {
		command.Env = append(command.Env, k+"="+v)
	}
	if web := os.Getenv("MAGICMEET_TEST_WEB"); web != "" {
		command.Env = append(command.Env, "MEET_STATIC_DIR="+web)
	}
	if err := command.Start(); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func(cmd *exec.Cmd, result chan error) { result <- cmd.Wait() }(command, done)
	t.Cleanup(func() {
		_ = command.Process.Signal(os.Interrupt)
		select {
		case <-done:
		case <-time.After(8 * time.Second):
			_ = command.Process.Kill()
			<-done
		}
	})
	newClient := func() *http.Client {
		jar, _ := cookiejar.New(nil)
		return &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: tlsConfig.RootCAs, MinVersion: tls.VersionTLS12}}, Jar: jar, Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	}
	client := newClient()
	wait := func(label string, check func() bool) {
		t.Helper()
		until := time.Now().Add(15 * time.Second)
		for time.Now().Before(until) {
			if check() {
				return
			}
			time.Sleep(100 * time.Millisecond)
		}
		var deliveries []map[string]any
		_ = meetDB.Table("rtc_event_deliveries").Select("event,attempts,last_error_code,completed_at").Find(&deliveries).Error
		t.Fatalf("timeout: %s; source deliveries: %v", label, deliveries)
	}
	wait("production Meet readiness", func() bool {
		res, e := client.Get("http://" + meetOperations + "/health/ready")
		if e != nil {
			return false
		}
		defer res.Body.Close()
		return res.StatusCode == 200
	})
	nativeTokens := map[*http.Client]string{}
	nativeChatTokens := map[*http.Client]string{}
	nativeAuthIDs := map[*http.Client]string{}
	var nativeLogin func(*http.Client) string
	request := func(c *http.Client, method, address string, body any, key, csrf string) (int, map[string]any) {
		t.Helper()
		var data []byte
		if body != nil {
			data, _ = json.Marshal(body)
		}
		r, err := http.NewRequest(method, address, bytes.NewReader(data))
		if err != nil {
			t.Fatal(err)
		}
		native := strings.HasPrefix(address, chatOrigin+"/api/client/rtc/") && !strings.HasSuffix(address, "/rtc/launch")
		if native {
			token := nativeTokens[c]
			if token == "" {
				token = nativeLogin(c)
				nativeTokens[c] = token
			}
			address = strings.Replace(address, chatOrigin+"/api/client/rtc/sessions", meetOrigin+"/api/v1/meetings", 1)
			address = strings.Replace(address, chatOrigin+"/api/client/rtc/preferences", meetOrigin+"/api/v1/preferences", 1)
			address = strings.Replace(address, chatOrigin+"/api/client/rtc/capabilities", meetOrigin+"/api/v1/capabilities", 1)
			address = strings.Replace(address, chatOrigin+"/api/client/rtc/invitations", meetOrigin+"/api/v1/invitations", 1)
			if bodyMap, ok := body.(map[string]any); ok {
				copy := map[string]any{}
				for k, v := range bodyMap {
					if k == "user_ids" {
						k = "principal_ids"
					}
					copy[k] = v
				}
				body = copy
				data, _ = json.Marshal(copy)
			}
			if strings.HasSuffix(address, "/invitations") {
				address = strings.TrimSuffix(address, "/invitations") + "/invite"
			}
			r.URL, _ = url.Parse(address)
			r.Body = io.NopCloser(bytes.NewReader(data))
			r.ContentLength = int64(len(data))
			r.Header.Set("Authorization", "Bearer "+token)
		}
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("X-RTC-Device-ID", "joint-device")
		r.Header.Set("X-RTC-Protocol", "participant-v2")
		r.Header.Set("Idempotency-Key", key)
		if native {
			// Native credentials never depend on browser cookies or Origin.
		} else if strings.HasPrefix(address, meetOrigin) {
			r.Header.Set("Origin", meetOrigin)
		} else {
			r.Header.Set("Origin", chatOrigin)
		}
		r.Header.Set("X-CSRF-Token", csrf)
		res, err := c.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var result map[string]any
		if err := json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&result); err != nil {
			t.Fatalf("invalid JSON from %s: %d", r.URL.Path, res.StatusCode)
		}
		return res.StatusCode, result
	}
	success := func(code int, v map[string]any) map[string]any {
		t.Helper()
		if code != 200 {
			t.Fatalf("request failed %d: %v", code, v)
		}
		if data, ok := v["data"].(map[string]any); ok {
			return data
		}
		return v
	}
	nativeLogin = func(c *http.Client) string {
		jsonRequest := func(method, address string, body any) map[string]any {
			raw, _ := json.Marshal(body)
			r, _ := http.NewRequest(method, address, bytes.NewReader(raw))
			r.Header.Set("Content-Type", "application/json")
			r.Header.Set("X-RTC-Device-ID", "joint-device")
			if strings.HasSuffix(address, "/api/client/auth/oidc-bootstrap") {
				if token := nativeChatTokens[c]; token != "" {
					r.Header.Set("Authorization", "Bearer "+token)
				} else {
					chatURL, _ := url.Parse(chatOrigin)
					for _, cookie := range c.Jar.Cookies(chatURL) {
						if cookie.Name == "user_session" {
							r.Header.Set("Authorization", "Bearer "+cookie.Value)
						}
					}
				}
			}

			res, err := c.Do(r)
			if err != nil {
				t.Fatal(err)
			}
			defer res.Body.Close()
			var value map[string]any
			if err := json.NewDecoder(res.Body).Decode(&value); err != nil {
				t.Fatal(err)
			}
			return success(res.StatusCode, value)
		}
		verifier := strings.Repeat("native-verifier-", 5)
		hash := sha256.Sum256([]byte(verifier))
		login := jsonRequest("POST", meetOrigin+"/api/v1/native/login", map[string]string{"challenge": base64.RawURLEncoding.EncodeToString(hash[:])})
		bootstrap := jsonRequest("POST", chatOrigin+"/api/client/auth/oidc-bootstrap", map[string]any{"authorize_url": login["authorize_url"], "view_transaction": login["transaction"]})
		form := url.Values{"code": {bootstrap["code"].(string)}, "view_transaction": {login["transaction"].(string)}}
		req, _ := http.NewRequest("POST", chatOrigin+"/oidc/native-code", strings.NewReader(form.Encode()))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		response, err := c.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		var authorization map[string]any
		_ = json.NewDecoder(response.Body).Decode(&authorization)
		response.Body.Close()
		success(response.StatusCode, authorization)
		auth := jsonRequest("POST", meetOrigin+"/api/v1/native/session", map[string]any{"transaction": login["transaction"], "verifier": verifier, "code": authorization["code"], "state": authorization["state"]})
		// The client is scoped to the same account even though the issuer cookie and
		// meeting native token are isolated credentials.
		nativeAuthIDs[c] = auth["auth_session_id"].(string)
		return auth["token"].(string)
	}

	login := func(c *http.Client, email string) {
		t.Helper()
		success(request(c, "POST", chatOrigin+"/api/client/auth/login", map[string]any{"email": email, "password": "test-password"}, "", ""))
	}
	login(client, alice.Email)
	// No credentials are supplied to the RP: follow its real authorization redirects
	// with the current Chat cookie, then verify its secure browser session.
	for _, address := range []string{meetOrigin + "/auth/login"} {
		for i := 0; i < 3; i++ {
			res, err := client.Get(address)
			if err != nil {
				t.Fatal(err)
			}
			_ = res.Body.Close()
			if res.StatusCode != 303 {
				t.Fatalf("OIDC redirect step %d: %d", i, res.StatusCode)
			}
			next, err := res.Location()
			if err != nil {
				t.Fatal(err)
			}
			address = next.String()
		}
	}
	me := success(request(client, "GET", meetOrigin+"/api/v1/me", nil, "", ""))
	user, ok := me["user"].(map[string]any)
	if !ok || user["user_id"] != alice.ID {
		t.Fatalf("OIDC subject mismatch: %v", me)
	}
	csrf := me["csrf_token"].(string)
	t.Log("real MagicChat OIDC code+PKCE/client_secret_basic login and parent check passed")
	var rpAuth struct {
		ID           string
		TokenVersion int64
	}
	if err := meetDB.Table("meet_auth_sessions").Select("id, token_version").Where("kind='oidc' AND subject=? AND status='active'", alice.ID).First(&rpAuth).Error; err != nil {
		t.Fatal(err)
	}
	if err := meetDB.Table("meet_auth_sessions").Where("id=?", rpAuth.ID).Update("token_expires_at", time.Now().Add(30*time.Second)).Error; err != nil {
		t.Fatal(err)
	}
	wait("real OIDC refresh with client secret", func() bool {
		var count int64
		return meetDB.Table("meet_auth_sessions").Where("id=? AND token_version>? AND status='active' AND refresh_status='ready'", rpAuth.ID, rpAuth.TokenVersion).Count(&count).Error == nil && count == 1
	})
	t.Log("client_secret_basic refresh preserves the original account authentication session")
	directory := success(request(client, "GET", meetOrigin+"/api/v1/directory/users?limit=100", nil, "", ""))
	items := directory["items"].([]any)
	if len(items) != 1 || items[0].(map[string]any)["sub"] != bob.ID {
		t.Fatal("OIDC user directory must include the peer and exclude the current user")
	}
	direct := success(request(client, "POST", meetOrigin+"/api/v1/conversations/direct", map[string]any{"user_id": bob.ID}, "", csrf))
	directAgain := success(request(client, "POST", meetOrigin+"/api/v1/conversations/direct", map[string]any{"user_id": bob.ID}, "", csrf))
	if direct["conversation_id"] == nil || direct["conversation_id"] != directAgain["conversation_id"] {
		t.Fatal("directory direct retry created another conversation")
	}
	createKey := uuid.Must(uuid.NewV7()).String()
	created := success(request(client, "POST", chatOrigin+"/api/client/rtc/sessions", map[string]any{"conversation_id": group.ID, "media_mode": "audio"}, createKey, ""))
	id, ok := created["id"].(string)
	if !ok {
		t.Fatalf("missing session: %v", created)
	}
	repeated := success(request(client, "POST", chatOrigin+"/api/client/rtc/sessions", map[string]any{"conversation_id": group.ID, "media_mode": "audio"}, createKey, ""))
	if repeated["id"] != id {
		t.Fatal("native retry created a second session")
	}
	var authCount int64
	expectedAuth := int64(2)
	if err := meetDB.Table("meet_auth_sessions").Where("kind='oidc' AND subject=?", alice.ID).Count(&authCount).Error; err != nil || authCount != expectedAuth {
		t.Fatalf("unstable native identity count=%d err=%v", authCount, err)
	}
	// The same principal is busy from the independently authenticated RP session.
	code, value := request(client, "POST", meetOrigin+"/api/v1/meetings", map[string]any{"media_mode": "audio"}, uuid.Must(uuid.NewV7()).String(), csrf)
	if code != 409 || value["error"] != "busy" {
		t.Fatalf("cross-entry busy: %d %v", code, value)
	}
	wait("real chat message bridge", func() bool {
		var n int64
		return chatDB.Model(&store.Message{}).Where("conversation_id=? AND sender_type='user' AND sender_id=?", group.ID, alice.ID).Count(&n).Error == nil && n > 0
	})
	if chatDB.Migrator().HasTable("rtc_sessions") {
		t.Fatal("MagicChat still owns meeting-state tables")
	}
	t.Log("native OIDC login, stable identity/idempotency, chat message bridge and cross-entry busy passed")
	if os.Getenv("MAGICMEET_JOINT_RECOVERY") == "1" {
		// Restart the real executable with the same database, keys and listeners.
		// The original command key and native authentication session survive.
		previousEnvironment := append([]string(nil), command.Env...)
		if err := command.Process.Signal(os.Interrupt); err != nil {
			t.Fatal(err)
		}
		select {
		case err := <-done:
			if err != nil {
				t.Fatal(err)
			}
		case <-time.After(8 * time.Second):
			t.Fatal("meeting service did not stop gracefully")
		}
		command = exec.Command(binary)
		command.Env, command.Stdout, command.Stderr = previousEnvironment, logFile, logFile
		done = make(chan error, 1)
		if err := command.Start(); err != nil {
			t.Fatal(err)
		}
		go func(cmd *exec.Cmd, result chan error) { result <- cmd.Wait() }(command, done)
		wait("restarted meeting service", func() bool {
			res, err := client.Get("http://" + meetOperations + "/health/ready")
			if err != nil {
				return false
			}
			defer res.Body.Close()
			return res.StatusCode == 200
		})
		retry := success(request(client, "POST", chatOrigin+"/api/client/rtc/sessions", map[string]any{"conversation_id": group.ID, "media_mode": "audio"}, createKey, ""))
		if retry["id"] != id {
			t.Fatal("service restart changed the command result")
		}
		joined := success(request(client, "POST", chatOrigin+"/api/client/rtc/sessions/"+id+"/join", map[string]any{"intent": "initial"}, uuid.Must(uuid.NewV7()).String(), ""))
		connectionID := joined["connection_id"].(string)
		var originalAuth string
		if err := meetDB.Table("rtc_connections").Where("id=?", connectionID).Pluck("auth_session_id", &originalAuth).Error; err != nil || originalAuth == "" {
			t.Fatal("missing bound authentication session")
		}
		identityUnavailable.Store(true)
		started := time.Now()
		wait("identity outage suspension and connection retirement", func() bool {
			var n int64
			return meetDB.Table("meet_auth_sessions a").Joins("JOIN rtc_connections c ON c.auth_session_id=a.id").Where("a.id=? AND a.status='suspended' AND c.id=? AND c.status='left'", originalAuth, connectionID).Count(&n).Error == nil && n == 1
		})
		if time.Since(started) > 10*time.Second {
			t.Fatal("identity outage cleanup exceeded ten seconds")
		}
		identityUnavailable.Store(false)
		wait("stable authentication mapping recovery", func() bool {
			var n int64
			return meetDB.Table("meet_auth_sessions").Where("id=? AND status='active'", originalAuth).Count(&n).Error == nil && n == 1
		})
		var retired int64
		if err := meetDB.Table("rtc_connections").Where("id=? AND status='left'", connectionID).Count(&retired).Error; err != nil || retired != 1 {
			t.Fatal("identity recovery revived retired media")
		}
		t.Log("real service restart preserves idempotency; identity outage retires connections and recovery preserves auth ID without reviving media")
	}
	// Invite through the real relation authority and bridge; queued notifications
	// must be cancelled when the meeting ends.
	wait("room ready for invitation", func() bool {
		var n int64
		return meetDB.Table("rtc_sessions").Where("id=? AND status<>'preparing'", id).Count(&n).Error == nil && n == 1
	})
	success(request(client, "POST", chatOrigin+"/api/client/rtc/sessions/"+id+"/invitations", map[string]any{"user_ids": []string{bob.ID}}, uuid.Must(uuid.NewV7()).String(), ""))
	wait("invitation notification bridge", func() bool {
		var n int64
		return chatDB.Model(&store.RTCNotification{}).Where("session_id=? AND user_id=? AND event='rtc.invitation.created'", id, bob.ID).Count(&n).Error == nil && n == 1
	})
	var notification store.RTCNotification
	if err := chatDB.Where("session_id=? AND user_id=? AND event='rtc.invitation.created'", id, bob.ID).First(&notification).Error; err != nil {
		t.Fatal(err)
	}
	var eligibility store.RTCIntegrationInvitation
	err = chatDB.First(&eligibility, "invitation_id=?", notification.InvitationID).Error
	if err != nil || !eligibility.Deliverable {
		t.Fatalf("live notification qualification failed: %+v %v", eligibility, err)
	}
	var borrowed int64
	if err := meetDB.Table("meeting_access_sources a").Joins("JOIN principals p ON p.id=a.principal_id").Where("a.session_id=? AND p.subject=?", id, bob.ID).Count(&borrowed).Error; err != nil || borrowed != 0 {
		t.Fatalf("invitation borrowed inviter's auth lease: count=%d err=%v", borrowed, err)
	}
	// End through the host and observe the irreversible event in Chat.
	success(request(client, "POST", chatOrigin+"/api/client/rtc/sessions/"+id+"/end", map[string]any{}, uuid.Must(uuid.NewV7()).String(), ""))
	wait("terminal event bridge", func() bool {
		var n int64
		return chatDB.Model(&store.RTCIntegrationTerminal{}).Where("session_id=?", id).Count(&n).Error == nil && n == 1
	})
	wait("session ended contract persisted", func() bool {
		var inbox, broadcasts int64
		return chatDB.Model(&store.RTCIntegrationInbox{}).Where("session_id=? AND event='rtc.session.ended'", id).Count(&inbox).Error == nil && inbox == 1 &&
			chatDB.Model(&store.RTCIntegrationEvent{}).Where("session_id=? AND event='rtc.session.ended'", id).Count(&broadcasts).Error == nil && broadcasts == 1
	})
	wait("invitation cancellation bridge", func() bool {
		var n int64
		return chatDB.Model(&store.RTCNotification{}).Where("session_id=? AND user_id=? AND event='rtc.invitation.cancelled'", id, bob.ID).Count(&n).Error == nil && n == 1
	})
	err = chatDB.First(&eligibility, "invitation_id=?", notification.InvitationID).Error
	if err != nil || eligibility.Status == "pending" {
		t.Fatalf("ended invitation remained deliverable: %+v %v", eligibility, err)
	}
	t.Log("invitation creation, live delivery qualification and terminal cancellation passed")
	wait("ended host lease cleanup", func() bool {
		var n int64
		return meetDB.Table("rtc_principal_leases l").Joins("JOIN principals p ON p.id=l.principal_id").Where("p.subject=?", alice.ID).Count(&n).Error == nil && n == 0
	})
	standalone := success(request(client, "POST", meetOrigin+"/api/v1/meetings", map[string]any{"media_mode": "audio"}, uuid.Must(uuid.NewV7()).String(), csrf))
	standaloneID := standalone["id"].(string)
	wait("standalone room ready", func() bool {
		var n int64
		return meetDB.Table("rtc_sessions").Where("id=? AND status='open'", standaloneID).Count(&n).Error == nil && n == 1
	})
	success(request(client, "POST", meetOrigin+"/api/v1/meetings/"+standaloneID+"/invite", map[string]any{"targets": []map[string]string{{"type": "user", "id": bob.ID, "conversation_id": direct["conversation_id"].(string)}, {"type": "group", "id": group.ID, "conversation_id": group.ID}}}, uuid.NewString(), csrf))
	wait("standalone target messages", func() bool {
		var n int64
		return chatDB.Model(&store.Message{}).Where("sender_type='user' AND sender_id=? AND CAST(body AS text) LIKE ?", alice.ID, "%"+standaloneID+"%").Count(&n).Error == nil && n >= 2
	})
	success(request(client, "POST", meetOrigin+"/api/v1/meetings/"+standaloneID+"/end", map[string]any{}, uuid.NewString(), csrf))
	t.Log("standalone OIDC directories, stable direct opening and mixed user/group invitations passed")

	// Restore a missing terminal card after the normal 24-hour delivery window.
	// Only the current Meet snapshot may repair it; invitations must not replay.
	if os.Getenv("MAGICMEET_TEST_RECONCILIATION") == "1" {
		var intents []struct {
			ID      string
			Payload []byte
		}
		if err := meetDB.Table("rtc_event_deliveries").Where("session_id=? AND event='rtc.message.intent'", id).Find(&intents).Error; err != nil {
			t.Fatal(err)
		}
		var terminalID, terminalMessageID string
		for _, intent := range intents {
			var p struct {
				Purpose   string `json:"purpose"`
				MessageID string `json:"message_id"`
			}
			if json.Unmarshal(intent.Payload, &p) == nil && p.Purpose == "session_ended" {
				terminalID = intent.ID
				terminalMessageID = p.MessageID
			}
		}
		if terminalID == "" || terminalMessageID == "" {
			t.Fatal("missing terminal card intent")
		}
		wait("terminal card original delivery", func() bool {
			var n int64
			return chatDB.Model(&store.Message{}).Where("id=?", terminalMessageID).Count(&n).Error == nil && n == 1
		})
		if err := chatDB.Where("id=?", terminalMessageID).Delete(&store.MessageRegistry{}).Error; err != nil {
			t.Fatal(err)
		}
		if err := chatDB.Where("id=?", terminalID).Delete(&store.RTCIntegrationInbox{}).Error; err != nil {
			t.Fatal(err)
		}
		for attempt := 0; attempt < 2; attempt++ {
			if err := meetDB.Table("rtc_event_deliveries").Where("id=?", terminalID).Updates(map[string]any{"completed_at": nil, "created_at": time.Now().Add(-25 * time.Hour), "next_attempt_at": time.Now().Add(-time.Second)}).Error; err != nil {
				t.Fatal(err)
			}
			wait("expired card reconciliation", func() bool {
				var completed, cards int64
				return meetDB.Table("rtc_event_deliveries").Where("id=? AND completed_at IS NOT NULL AND last_error_code='reconciled'", terminalID).Count(&completed).Error == nil && completed == 1 && chatDB.Model(&store.Message{}).Where("id=?", terminalMessageID).Count(&cards).Error == nil && cards == 1
			})
		}
		t.Log("25-hour card reconciliation uses current state and preserves stable ID on lost acknowledgement")
	}

	if os.Getenv("MAGICMEET_JOINT_NATIVE_MEDIA") == "1" {
		upstream, _ := url.Parse(meetOrigin)
		gateway := httputil.NewSingleHostReverseProxy(upstream)
		gateway.Transport = &http.Transport{TLSClientConfig: &tls.Config{RootCAs: tlsConfig.RootCAs, MinVersion: tls.VersionTLS12}}
		signal := httptest.NewServer(gateway)
		defer signal.Close()
		f := &rtcMediaFixture{db: chatDB, remoteDB: meetDB, meetingURL: meetOrigin, server: chat, livekitURL: signal.URL, ctx: ctx, users: []store.User{alice, bob}, conversation: group}
		f.cookies = []*http.Cookie{loginRTCTestUser(t, chat, alice.Email), loginRTCTestUser(t, chat, bob.Email)}
		f.request = func(user int, path string, body map[string]any) map[string]any {
			t.Helper()
			caller, err := f.nativeClient(user, "native-media")
			if err != nil {
				t.Fatal(err)
			}
			method := "GET"
			if body != nil {
				method = "POST"
			}
			result, err := caller.request(ctx, method, path, body)
			if err != nil {
				t.Fatal(err)
			}
			return result
		}
		wait("prior room cleanup before media", func() bool { var n int64; return meetDB.Table("rtc_principal_leases").Count(&n).Error == nil && n == 0 })
		for _, mode := range []string{"audio", "video"} {
			runRTCParticipantSoakFixture(t, f, mode, 2, 5*time.Second)
		}
	}
	if rawDuration := os.Getenv("MAGICMEET_JOINT_SOAK"); rawDuration != "" {
		duration, err := time.ParseDuration(rawDuration)
		if err != nil || duration < 5*time.Second || duration > 2*time.Hour {
			t.Fatal("joint soak duration must be between 5s and 2h")
		}
		upstream, _ := url.Parse(meetOrigin)
		gateway := httputil.NewSingleHostReverseProxy(upstream)
		gateway.Transport = &http.Transport{TLSClientConfig: &tls.Config{RootCAs: tlsConfig.RootCAs, MinVersion: tls.VersionTLS12}}
		signal := httptest.NewServer(gateway)
		defer signal.Close()

		f := &rtcMediaFixture{db: chatDB, remoteDB: meetDB, caFile: filepath.Join(dir, "ca.pem"), server: chat, meetingURL: meetOrigin, livekitURL: signal.URL, ctx: ctx, users: []store.User{alice, bob}, conversation: group}
		f.cookies = []*http.Cookie{loginRTCTestUser(t, chat, alice.Email), loginRTCTestUser(t, chat, bob.Email)}
		f.request = func(user int, path string, body map[string]any) map[string]any {
			t.Helper()
			caller, err := f.nativeClient(user, "joint-fixture")
			if err != nil {
				t.Fatal(err)
			}
			method := "GET"
			if body != nil {
				method = "POST"
			}
			result, err := caller.request(ctx, method, path, body)
			if err != nil {
				t.Fatal(err)
			}
			return result
		}
		for _, mode := range []string{"audio", "video"} {
			t.Logf("joint soak mode=%s members=100", mode)
			runRTCParticipantSoakFixture(t, f, mode, 100, duration)
		}
	}
	if mobile := os.Getenv("MAGICMEET_JOINT_MOBILE"); mobile != "" {
		nonce := os.Getenv("RTC_MOBILE_TEST_NONCE")
		if nonce == "" {
			t.Fatal("RTC_MOBILE_TEST_NONCE required")
		}
		direct := store.Conversation{ID: uuid.NewString(), Name: "Joint direct", Kind: "direct", Status: "active", PostingPolicy: "open", CreatedByUserID: alice.ID, CreatedAt: now, UpdatedAt: now}
		if err := chatDB.Create(&direct).Error; err != nil {
			t.Fatal(err)
		}
		for _, u := range []store.User{alice, bob} {
			if err := chatDB.Create(&store.ConversationMember{ConversationID: direct.ID, MemberType: "user", MemberID: u.ID, Role: "member", JoinedAt: now}).Error; err != nil {
				t.Fatal(err)
			}
		}

		f := &rtcMediaFixture{db: chatDB, remoteDB: meetDB, caFile: filepath.Join(dir, "ca.pem"), server: chat, meetingURL: meetOrigin, livekitURL: strings.Replace(meetOrigin, "https:", "wss:", 1), ctx: ctx, users: []store.User{alice, bob}, conversation: direct}
		f.cookies = []*http.Cookie{loginRTCTestUser(t, chat, alice.Email), loginRTCTestUser(t, chat, bob.Email)}
		f.request = func(user int, path string, body map[string]any) map[string]any {
			t.Helper()
			caller, err := f.nativeClient(user, "joint-fixture")
			if err != nil {
				t.Fatal(err)
			}
			method := "GET"
			if body != nil {
				method = "POST"
			}
			result, err := caller.request(ctx, method, path, body)
			if err != nil {
				t.Fatal(err)
			}
			return result
		}
		runRTCMobileAppFixture(t, f, mobile, nonce)
	}
	if browser := os.Getenv("MAGICMEET_JOINT_COMPONENTS"); browser != "" {
		// The Go client still verifies the joint CA; Vite exposes an isolated
		// loopback HTTP origin for the Electron production-component harness.
		upstream, _ := url.Parse(chatOrigin)
		proxy := httputil.NewSingleHostReverseProxy(upstream)
		proxy.Transport = &http.Transport{TLSClientConfig: &tls.Config{RootCAs: tlsConfig.RootCAs, MinVersion: tls.VersionTLS12}}
		director := proxy.Director
		proxy.Director = func(r *http.Request) {
			director(r)
			r.Host = upstream.Host
			if r.Header.Get("Origin") != "" {
				r.Header.Set("Origin", chatOrigin)
			}
		}
		proxy.ModifyResponse = func(r *http.Response) error {
			if r.StatusCode != 200 || r.Request.Method != "POST" || !strings.HasSuffix(r.Request.URL.Path, "/join") {
				return nil
			}
			var payload map[string]any
			if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
				return err
			}
			_ = r.Body.Close()
			if data, ok := payload["data"].(map[string]any); ok {
				origin := os.Getenv("MAGICMEET_COMPONENT_ORIGIN")
				if origin == "" {
					origin = "http://127.0.0.1:17472"
				}
				data["livekit_url"] = origin + "/api/client/rtc/livekit"
			}
			raw, err := json.Marshal(payload)
			r.Body = io.NopCloser(bytes.NewReader(raw))
			r.ContentLength = int64(len(raw))
			r.Header.Set("Content-Length", strconv.Itoa(len(raw)))
			return err
		}
		loopback := httptest.NewServer(proxy)
		defer loopback.Close()

		f := &rtcMediaFixture{db: chatDB, remoteDB: meetDB, caFile: filepath.Join(dir, "ca.pem"), server: chat, meetingURL: meetOrigin, livekitURL: loopback.URL + "/api/client/rtc/livekit", ctx: ctx, users: []store.User{alice, bob}, conversation: group}
		f.cookies = []*http.Cookie{loginRTCTestUser(t, chat, alice.Email), loginRTCTestUser(t, chat, bob.Email)}
		// Point browser SDK signaling at its same-origin Vite proxy rather than
		// leaking this fixture's CA into Electron's production trust settings.
		f.server.URL = loopback.URL
		runRTCBrowserFixture(t, f, browser)
		f.server.URL = chatOrigin
	}
	if ready := os.Getenv("MAGICMEET_JOINT_READY"); ready != "" {
		data, _ := json.Marshal(map[string]string{"chat_url": chatOrigin, "meet_url": meetOrigin, "ca": filepath.Join(dir, "ca.pem"), "stop_file": ready + ".stop"})
		if err := os.WriteFile(ready, data, 0600); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Remove(ready); _ = os.Remove(ready + ".stop") })
		t.Log("isolated joint browser fixture ready")
		until := time.Now().Add(30 * time.Minute)
		for {
			if _, err := os.Stat(ready + ".stop"); err == nil {
				break
			}
			if time.Now().After(until) {
				t.Fatal("joint browser fixture not stopped within 30 minutes")
			}
			time.Sleep(200 * time.Millisecond)
		}
	}
	// Cover the refresh-backed parent used by real desktop/mobile SDK logins.
	// Access-token expiry alone must not revoke that still-valid parent.
	nativeAccount := newClient()
	loginBody, _ := json.Marshal(map[string]string{"email": alice.Email, "password": "test-password"})
	nativeRequest, _ := http.NewRequest("POST", chatOrigin+"/api/client/auth/login", bytes.NewReader(loginBody))
	nativeRequest.Header.Set("Content-Type", "application/json")
	nativeRequest.Header.Set("X-MagicChat-Native-Session", "2")
	nativeResponse, err := nativeAccount.Do(nativeRequest)
	if err != nil {
		t.Fatal(err)
	}
	var nativeEnvelope map[string]any
	err = json.NewDecoder(nativeResponse.Body).Decode(&nativeEnvelope)
	_ = nativeResponse.Body.Close()
	if err != nil {
		t.Fatal(err)
	}
	nativeData := success(nativeResponse.StatusCode, nativeEnvelope)
	credential, ok := nativeData["mobile_session"].(map[string]any)
	if !ok {
		t.Fatal("native account login did not return a native session")
	}
	nativeChatTokens[nativeAccount], ok = credential["token"].(string)
	if !ok || nativeChatTokens[nativeAccount] == "" {
		t.Fatal("native account credential missing")
	}
	_ = nativeLogin(nativeAccount)
	var nativeParent store.UserSession
	if err := chatDB.Where("token_hash=?", auth.HashSessionToken(nativeChatTokens[nativeAccount])).First(&nativeParent).Error; err != nil {
		t.Fatal(err)
	}
	if nativeParent.RefreshTokenHash == nil {
		t.Fatal("native parent must have a refresh lifetime")
	}
	if err := chatDB.Model(&nativeParent).Update("expires_at", time.Now().Add(-time.Second)).Error; err != nil {
		t.Fatal(err)
	}
	var checkedAt time.Time
	if err := meetDB.Table("meet_auth_sessions").Select("checked_at").Where("id=?", nativeAuthIDs[nativeAccount]).Scan(&checkedAt).Error; err != nil {
		t.Fatal(err)
	}
	wait("native refresh-backed parent remains valid after access expiry", func() bool {
		var n int64
		return meetDB.Table("meet_auth_sessions").Where("id=? AND status='active' AND checked_at>?", nativeAuthIDs[nativeAccount], checkedAt).Count(&n).Error == nil && n == 1
	})
	t.Log("native access expiry preserves the refresh-backed parent")
	// Revoke the complete parent lifetime, including native refresh credentials.
	revokedAt := time.Now().Add(-time.Second)
	if err := chatDB.Model(&store.UserSession{}).Where("user_id=?", alice.ID).Updates(map[string]any{"expires_at": revokedAt, "refresh_expires_at": revokedAt, "refresh_absolute_expires_at": revokedAt}).Error; err != nil {
		t.Fatal(err)
	}
	started := time.Now()
	wait("parent logout convergence", func() bool {
		var n int64
		return meetDB.Table("meet_auth_sessions").Where("subject=? AND status='active'", alice.ID).Count(&n).Error == nil && n == 0
	})
	if time.Since(started) > 10*time.Second {
		t.Fatal("parent revocation exceeded 10s")
	}
	t.Logf("real parent revocation converged in %s", time.Since(started))
	wait("signed back-channel logout acknowledged", func() bool {
		var total, pending int64
		q := chatDB.Model(&store.OIDCRecord{}).Where("kind='logout-notice' AND subject=?", alice.ID)
		return q.Count(&total).Error == nil && q.Where("active=true").Count(&pending).Error == nil && total > 0 && pending == 0
	})
	wait("client-secret token revocation and ciphertext destruction", func() bool {
		var count int64
		return meetDB.Table("meet_auth_sessions").Where("id=? AND status='revoked' AND refresh_status='destroyed' AND token_ciphertext IS NULL", rpAuth.ID).Count(&count).Error == nil && count == 1
	})
	t.Log("signed logout and client_secret_basic revocation destroy persisted token ciphertext")
}
