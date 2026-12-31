package uimedia

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"

	uiapp "app/internal/application/uimessages"
	"app/internal/config"
	"app/internal/store"
	"app/internal/uimessage"

	"github.com/glebarez/sqlite"
	"golang.org/x/net/dns/dnsmessage"
	"gorm.io/gorm"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func redirectDNS(t *testing.T) *atomic.Bool {
	t.Helper()
	server, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { server.Close() })
	failed := &atomic.Bool{}
	failed.Store(true)
	go func() {
		buffer := make([]byte, 4096)
		for {
			n, peer, err := server.ReadFrom(buffer)
			if err != nil {
				return
			}
			var query dnsmessage.Message
			if query.Unpack(buffer[:n]) != nil {
				continue
			}
			answer := dnsmessage.Message{Header: dnsmessage.Header{ID: query.ID, Response: true, RecursionDesired: query.RecursionDesired, RecursionAvailable: true}, Questions: query.Questions}
			if failed.Load() {
				answer.RCode = dnsmessage.RCodeServerFailure
			} else {
				for _, question := range query.Questions {
					if question.Type == dnsmessage.TypeA {
						answer.Answers = append(answer.Answers, dnsmessage.Resource{
							Header: dnsmessage.ResourceHeader{Name: question.Name, Type: dnsmessage.TypeA, Class: dnsmessage.ClassINET, TTL: 60},
							Body:   &dnsmessage.AResource{A: [4]byte{93, 184, 216, 34}},
						})
					}
				}
			}
			if packet, err := answer.Pack(); err == nil {
				_, _ = server.WriteTo(packet, peer)
			}
		}
	}()
	previous := net.DefaultResolver
	net.DefaultResolver = &net.Resolver{PreferGo: true, Dial: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "udp", server.LocalAddr().String())
	}}
	t.Cleanup(func() { net.DefaultResolver = previous })
	return failed
}

func TestRedirectDNSFailureRemainsTransient(t *testing.T) {
	failed := redirectDNS(t)
	client := NewHTTPClient()
	// Only the production redirect validation resolves DNS; resource transport
	// stays in memory so this test never connects to an external resource server.
	client.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if req.URL.Hostname() == "93.184.216.34" {
			return &http.Response{StatusCode: http.StatusFound, Header: http.Header{"Location": {"https://redirect-resource.test/image"}}, Body: io.NopCloser(strings.NewReader("")), Request: req}, nil
		}
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader("resource")), Request: req}, nil
	})
	resources := Resources{Client: client}
	const source = "https://93.184.216.34/image"
	_, err := resources.Download(t.Context(), source, 64)
	var failure uiapp.Error
	if !errors.As(err, &failure) || failure.Code != "internal_error" || failure.RejectMessage {
		t.Fatalf("transient redirect DNS error changed classification: %v", err)
	}
	failed.Store(false)
	data, err := resources.Download(t.Context(), source, 64)
	if err != nil || string(data) != "resource" {
		t.Fatalf("same resource must recover after DNS recovers: %q %v", data, err)
	}

	failed.Store(true)
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { sqlDB.Close() })
	if err := db.AutoMigrate(&store.UIIngestBucket{}, &store.UIIngestLease{}); err != nil {
		t.Fatal(err)
	}
	service := uiapp.NewService(uiapp.Dependencies{DB: db, Config: config.DefaultUIMessagesConfig(), Resources: resources})
	body, err := service.PrepareResources(t.Context(), "app", uimessage.Body{Type: "ui", Blocks: []uimessage.Block{{Type: "link", Title: "Link", URL: "https://example.com", Icon: source}}})
	if err != nil || body.Blocks[0].Icon != "" || body.Blocks[0].IconFileID != "" {
		t.Fatalf("transient redirect DNS error must degrade an optional icon: %+v %v", body, err)
	}
}
