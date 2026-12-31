package httpserver

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
)

// Test-only Linux media generator. Business handlers and all credential checks
// remain in the two real services. Bootstrap cookies pass via stdin only.
func registerRTCContainerBotWorker(t *testing.T, api *rtcBotAPI, router *echo.Echo, media string) {
	t.Helper()
	binary := os.Getenv("LIVEKIT_BROWSER_BOT_CONTAINER_BINARY")
	directory := filepath.Dir(binary)
	if filepath.Dir(media) != directory {
		t.Fatal("container worker binary and media must share the private fixture directory")
	}
	reservation, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := reservation.Addr().(*net.TCPAddr).Port
	_ = reservation.Close()
	name := "magicmeet-media-worker-" + uuid.NewString()
	args := []string{"run", "--rm", "-i", "--name", name, "--cpus", "4", "--memory", "2560m", "--network", "bridge", "-p", fmt.Sprintf("127.0.0.1:%d:20999", port), "-v", directory + ":/fixture:ro", "--entrypoint", "/fixture/" + filepath.Base(binary)}
	for _, value := range os.Environ() {
		key, _, _ := strings.Cut(value, "=")
		if strings.HasPrefix(key, "LIVEKIT_BROWSER_") || key == "GOMAXPROCS" {
			args = append(args, "-e", value)
		}
	}
	args = append(args, "-e", "LIVEKIT_BROWSER_BOT_WORKER=true", "-e", "LIVEKIT_BROWSER_BOT_CONTAINER_WORKER=true", "-e", "LIVEKIT_BROWSER_BOT_UDP_READ_BUFFER_KIB=256", "caddy:2.10-alpine", "-test.run", "^TestRTCBotWorker$", "-test.v", "-test.timeout", "5h")
	command := exec.Command("docker", args...)
	input, err := command.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	command.Stdout, command.Stderr = os.Stdout, os.Stderr
	if err := command.Start(); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- command.Wait() }()
	target, _ := url.Parse(fmt.Sprintf("http://127.0.0.1:%d", port))
	client := &http.Client{Timeout: 2 * time.Second, Transport: &http.Transport{Proxy: nil}}
	t.Cleanup(func() {
		response, _ := client.Post(target.String()+"/__rtc-test/worker-stop", "application/json", nil)
		if response != nil {
			_ = response.Body.Close()
		}
		select {
		case <-done:
		case <-time.After(10 * time.Second):
			_ = exec.Command("docker", "rm", "-f", name).Run()
			_ = command.Process.Kill()
			<-done
		}
	})
	fromContainer := func(value string) string {
		u, err := url.Parse(value)
		if err != nil || u.Hostname() != "127.0.0.1" || u.Scheme != "http" {
			t.Fatal("container bootstrap requires an isolated loopback HTTP proxy")
		}
		u.Host = "host.docker.internal:" + u.Port()
		return u.String()
	}
	if err := json.NewEncoder(input).Encode(rtcBotWorkerBootstrap{MeetingURL: api.fixture.meetingURL, Native: nativeWorkerCredentials(t, api), URL: fromContainer(api.url), LiveKitURL: fromContainer(api.livekitURL), MediaDir: "/fixture/media", Cookies: api.cookies}); err != nil {
		t.Fatal("container bootstrap failed")
	}
	_ = input.Close()
	ready := false
	deadline := time.Now().Add(30 * time.Second)
	for time.Now().Before(deadline) {
		response, err := client.Get(target.String() + "/__rtc-test/bots/stats")
		if err == nil {
			ready = response.StatusCode == 200
			_ = response.Body.Close()
			if ready {
				break
			}
		}
		time.Sleep(200 * time.Millisecond)
	}
	if !ready {
		t.Fatal("Linux media worker did not become ready")
	}
	proxy := httputil.NewSingleHostReverseProxy(target)
	proxy.Transport = &http.Transport{Proxy: nil}
	for _, path := range []string{"/__rtc-test/bots/*", "/__rtc-test/cpu-profile", "/__rtc-test/heap", "/__rtc-test/goroutine"} {
		router.Any(path, echo.WrapHandler(proxy))
	}
	t.Log("isolated Linux media generator ready; business services remain separate")
}
