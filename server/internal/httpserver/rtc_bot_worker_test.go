package httpserver

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/http/pprof"
	"net/url"
	"os"
	"os/exec"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
)

type rtcBotWorkerBootstrap struct {
	URL, LiveKitURL, MediaDir string
	MeetingURL                string
	Native                    []rtcNativeWorkerCredential
	Cookies                   []*http.Cookie
}

type rtcNativeWorkerCredential struct{ Token, Device string }

func nativeWorkerCredentials(t *testing.T, api *rtcBotAPI) []rtcNativeWorkerCredential {
	t.Helper()
	result := make([]rtcNativeWorkerCredential, len(api.cookies))
	for i := range api.cookies {
		caller, err := api.fixture.nativeClient(i, fmt.Sprintf("load-bot-%d", i))
		if err != nil {
			t.Fatal(err)
		}
		result[i] = rtcNativeWorkerCredential{Token: caller.token, Device: caller.device}
	}
	return result
}

type rtcBotWorkerReady struct {
	URL string
	PID int
}

// Test-binary-only child process. Credentials pass through inherited anonymous
// pipes, never command arguments, output logs or a persistent bootstrap file.
func TestRTCBotWorker(t *testing.T) {
	if os.Getenv("LIVEKIT_BROWSER_BOT_WORKER") != "true" {
		t.Skip("only launched by the isolated browser fixture")
	}
	input, output := os.NewFile(3, "bootstrap"), os.NewFile(4, "ready")
	container := os.Getenv("LIVEKIT_BROWSER_BOT_CONTAINER_WORKER") == "true"
	if container {
		input, output = os.Stdin, os.Stderr
	}
	defer input.Close()
	defer output.Close()
	var config rtcBotWorkerBootstrap
	if err := json.NewDecoder(input).Decode(&config); err != nil {
		t.Fatal("worker bootstrap could not be decoded")
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	client := &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{Proxy: nil}}
	fixture := &rtcMediaFixture{nativeClients: map[string]*rtcNativeCaller{}}
	for i, value := range config.Native {
		fixture.nativeClients[fmt.Sprintf("%d:%s", i, value.Device)] = &rtcNativeCaller{client: client, origin: config.MeetingURL, token: value.Token, device: value.Device}
	}
	api := &rtcBotAPI{fixture: fixture, url: config.URL, livekitURL: config.LiveKitURL, cookies: config.Cookies, client: client, ctx: ctx}
	api.dutIdentity = func(ctx context.Context, session string) (string, error) {
		req, err := http.NewRequestWithContext(ctx, "GET", config.URL+"/__rtc-test/bot-dut?session_id="+url.QueryEscape(session), nil)
		if err != nil {
			return "", err
		}
		response, err := client.Do(req)
		if err != nil {
			return "", err
		}
		defer response.Body.Close()
		var identity struct{ Identity string }
		if response.StatusCode != http.StatusOK {
			return "", fmt.Errorf("DUT is not joined")
		}
		err = json.NewDecoder(response.Body).Decode(&identity)
		return identity.Identity, err
	}
	router := echo.New()
	registerRTCBotHandlers(t, api, router, config.MediaDir)
	done := make(chan struct{}, 1)
	router.POST("/__rtc-test/worker-stop", func(c echo.Context) error {
		select {
		case done <- struct{}{}:
		default:
		}
		return c.NoContent(http.StatusNoContent)
	})
	if os.Getenv("LIVEKIT_BROWSER_PROFILE") == "true" {
		router.GET("/__rtc-test/cpu-profile", echo.WrapHandler(http.HandlerFunc(pprof.Profile)))
		router.GET("/__rtc-test/heap", echo.WrapHandler(pprof.Handler("heap")))
		router.GET("/__rtc-test/goroutine", echo.WrapHandler(pprof.Handler("goroutine")))
	}
	server := httptest.NewUnstartedServer(router)
	if container {
		listener, err := net.Listen("tcp", "0.0.0.0:20999")
		if err != nil {
			t.Fatal(err)
		}
		_ = server.Listener.Close()
		server.Listener = listener
	}
	server.Start()
	t.Cleanup(server.Close)
	if err := json.NewEncoder(output).Encode(rtcBotWorkerReady{URL: server.URL, PID: os.Getpid()}); err != nil {
		t.Fatal("worker readiness could not be written")
	}
	select {
	case <-done:
	case <-time.After(24 * time.Hour):
		t.Fatal("worker timed out")
	}
}

func registerRTCBotWorkerProxy(t *testing.T, api *rtcBotAPI, router *echo.Echo, dir string) {
	t.Helper()
	// This parent-only lookup replaces the shared-memory DB read in the child;
	// every robot's join/admission/activation still uses the real business API.
	router.GET("/__rtc-test/bot-dut", func(c echo.Context) error {
		if _, err := uuid.Parse(c.QueryParam("session_id")); err != nil {
			return c.NoContent(http.StatusBadRequest)
		}
		identity, err := api.dutIdentity(c.Request().Context(), c.QueryParam("session_id"))
		if err != nil {
			return c.NoContent(http.StatusConflict)
		}
		return c.JSON(http.StatusOK, map[string]string{"identity": identity})
	})
	if os.Getenv("LIVEKIT_BROWSER_BOT_CONTAINER_BINARY") != "" {
		registerRTCContainerBotWorker(t, api, router, dir)
		return
	}
	bootstrapRead, bootstrapWrite, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer bootstrapWrite.Close()
	defer bootstrapRead.Close()
	readyRead, readyWrite, err := os.Pipe()
	if err != nil {
		bootstrapRead.Close()
		t.Fatal(err)
	}
	defer readyRead.Close()
	defer readyWrite.Close()
	binary, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	command := exec.Command(binary, "-test.run", "^TestRTCBotWorker$", "-test.v", "-test.timeout", "24h")
	command.Env = append(os.Environ(), "LIVEKIT_BROWSER_BOT_WORKER=true")
	command.ExtraFiles = []*os.File{bootstrapRead, readyWrite}
	command.Stdout, command.Stderr = os.Stdout, os.Stderr
	if err := command.Start(); err != nil {
		bootstrapRead.Close()
		readyWrite.Close()
		t.Fatal(err)
	}
	bootstrapRead.Close()
	readyWrite.Close()
	exited := make(chan error, 1)
	go func() { exited <- command.Wait() }()
	var ready rtcBotWorkerReady
	t.Cleanup(func() {
		if ready.URL != "" {
			client := &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{Proxy: nil}}
			response, _ := client.Post(ready.URL+"/__rtc-test/worker-stop", "application/json", nil)
			if response != nil {
				response.Body.Close()
			}
		}
		select {
		case <-exited:
		case <-time.After(15 * time.Second):
			_ = command.Process.Kill()
			<-exited
		}
	})
	if err := json.NewEncoder(bootstrapWrite).Encode(rtcBotWorkerBootstrap{MeetingURL: api.fixture.meetingURL, Native: nativeWorkerCredentials(t, api), URL: api.url, LiveKitURL: api.livekitURL, MediaDir: dir, Cookies: api.cookies}); err != nil {
		t.Fatal("worker bootstrap write failed")
	}
	bootstrapWrite.Close()
	type readiness struct {
		value rtcBotWorkerReady
		err   error
	}
	decoded := make(chan readiness, 1)
	go func() {
		var value rtcBotWorkerReady
		err := json.NewDecoder(readyRead).Decode(&value)
		decoded <- readiness{value, err}
	}()
	select {
	case result := <-decoded:
		if result.err != nil {
			t.Fatal("worker readiness failed")
		}
		ready = result.value
	case <-time.After(20 * time.Second):
		t.Fatal("worker readiness timed out")
	}
	target, err := url.Parse(ready.URL)
	if err != nil || target.Scheme != "http" || net.ParseIP(target.Hostname()) == nil || !net.ParseIP(target.Hostname()).IsLoopback() || ready.PID != command.Process.Pid {
		t.Fatal("invalid worker readiness")
	}
	proxy := httputil.NewSingleHostReverseProxy(target)
	proxy.Transport = &http.Transport{Proxy: nil}
	proxy.ModifyResponse = func(response *http.Response) error {
		if response.Request.URL.Path != "/__rtc-test/bots/stats" || response.StatusCode != http.StatusOK {
			return nil
		}
		defer response.Body.Close()
		var stats map[string]any
		if err := json.NewDecoder(response.Body).Decode(&stats); err != nil {
			return err
		}
		stats["business_process_id"] = os.Getpid()
		stats["business_process_cpu_seconds"] = rtcBotProcessCPU()
		stats["business_go_runtime"] = rtcBotRuntimeStats()
		raw, err := json.Marshal(stats)
		if err != nil {
			return err
		}
		response.Body = io.NopCloser(bytes.NewReader(raw))
		response.ContentLength = int64(len(raw))
		response.Header.Set("Content-Length", fmt.Sprint(len(raw)))
		return nil
	}
	for _, path := range []string{"/__rtc-test/bots/*", "/__rtc-test/cpu-profile", "/__rtc-test/heap", "/__rtc-test/goroutine"} {
		router.Any(path, echo.WrapHandler(proxy))
	}
	t.Logf("RTC robot worker pid=%d business_pid=%d, shared container quota", ready.PID, os.Getpid())
}

func TestRTCBotRequestRetainsBusinessCredentials(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer meeting-only" || r.Header.Get("Cookie") != "" || r.Header.Get("X-RTC-Device-ID") != "load-bot-1" || r.Header.Get("Idempotency-Key") == "" || r.Method != "POST" || r.URL.Path != "/api/v1/meetings/test/join" {
			t.Error("business request lost independent native credentials")
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"accepted":true}`)
	}))
	defer server.Close()
	fixture := &rtcMediaFixture{nativeClients: map[string]*rtcNativeCaller{"1:load-bot-1": {client: server.Client(), origin: server.URL, token: "meeting-only", device: "load-bot-1"}}}
	api := &rtcBotAPI{fixture: fixture}
	result, err := rtcBotRequest(context.Background(), api, 1, "POST", "/sessions/test/join", map[string]any{})
	if err != nil || result["accepted"] != true {
		t.Fatalf("request failed: %v", err)
	}
}
