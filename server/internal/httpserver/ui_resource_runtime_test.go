package httpserver

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestUIResourceDownloadRuntime(t *testing.T) {
	var attempts atomic.Int64
	source := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts.Add(1)
		switch r.URL.Path {
		case "/slow":
			<-r.Context().Done()
		case "/failure":
			w.WriteHeader(503)
		case "/limited":
			w.WriteHeader(429)
		case "/missing":
			w.WriteHeader(404)
		case "/large":
			w.Header().Set("Content-Length", "2048")
			w.Write([]byte(strings.Repeat("x", 2048)))
		case "/chunked":
			w.(http.Flusher).Flush()
			w.Write([]byte(strings.Repeat("x", 2048)))
		default:
			w.Write([]byte("valid bytes"))
		}
	}))
	defer source.Close()
	previous := uiResourceClient
	uiResourceClient = source.Client()
	defer func() { uiResourceClient = previous }()
	for _, tc := range []struct{ path, code string }{{"/failure", "internal_error"}, {"/limited", "rate_limited"}, {"/missing", "invalid_request"}, {"/large", "request_too_large"}, {"/chunked", "request_too_large"}, {"/slow", "internal_error"}} {
		t.Run(tc.path, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 80*time.Millisecond)
			defer cancel()
			data, err := downloadUIResource(ctx, source.URL+tc.path, 1024)
			var failure appRequestFailure
			if !errors.As(err, &failure) || failure.Code != tc.code || len(data) != 0 {
				t.Fatalf("unexpected result %d %v", len(data), err)
			}
		})
	}
	before := attempts.Load()
	for i := 0; i < 100; i++ {
		if _, err := downloadUIResource(t.Context(), source.URL+"/failure", 1024); err == nil {
			t.Fatal("failure accepted")
		}
	}
	if attempts.Load()-before != 100 {
		t.Fatal("download retried internally without admission")
	}
	data, err := downloadUIResource(t.Context(), source.URL+"/ok", 1024)
	if err != nil || string(data) != "valid bytes" {
		t.Fatalf("failed to recover: %q %v", data, err)
	}
	t.Logf("100 sustained TLS failures, no implicit retries; valid request recovered")
}
