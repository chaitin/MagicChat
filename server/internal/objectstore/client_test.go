package objectstore

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"app/internal/config"
)

func TestPruneGeneratedOnlyDeletesExpiredSupersededGroupImages(t *testing.T) {
	const prefix = "avatars/conversations/g/generated/"
	key := func(s string) string { return prefix + strings.Repeat(s, 64) + ".webp" }
	deleted := make(chan string, 8)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodDelete {
			if r.Header.Get("If-Match") != "etag" {
				t.Error("missing conditional delete")
			}
			deleted <- r.URL.Path
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if r.URL.Query().Get("prefix") != prefix {
			t.Error("wrong listing prefix")
		}
		fmt.Fprint(w, "<ListBucketResult>")
		for _, k := range []string{key("a"), key("b"), key("c"), key("d"), prefix + "custom.webp", strings.Replace(key("c"), "/g/", "/other/", 1)} {
			year := 2024
			if k == key("d") {
				year = 2026
			}
			fmt.Fprintf(w, "<Contents><Key>%s</Key><ETag>etag</ETag><LastModified>%d-01-01T00:00:00Z</LastModified></Contents>", k, year)
		}
		fmt.Fprint(w, "</ListBucketResult>")
	}))
	defer srv.Close()
	ctx := context.Background()
	client, err := New(ctx, config.StorageConfig{Provider: "s3", Endpoint: srv.URL, ForcePathStyle: true, Region: "test", AccessKeyID: "test", SecretAccessKey: "test", Buckets: config.StorageBucketsConfig{Public: "public"}})
	if err != nil {
		t.Fatal(err)
	}
	if err := client.PruneGenerated(ctx, "g", "/"+key("a"), "/"+key("b"), time.Date(2025, 1, 1, 0, 0, 0, 0, time.UTC)); err != nil {
		t.Fatal(err)
	}
	if len(deleted) != 1 || <-deleted != "/public/"+key("c") {
		t.Fatal("unexpected deletion")
	}
}

func TestPublicObjectURLUsesPublicBucketHostname(t *testing.T) {
	client := &Client{cfg: config.StorageConfig{
		Buckets: config.StorageBucketsConfig{Public: "chat-public-1450770193"},
		AssetHostnames: config.StorageAssetHostnamesConfig{
			Public: "chat-public-1450770193.cos.ap-guangzhou.myqcloud.com",
		},
	}}

	got, err := client.PublicObjectURL("avatars/alice.webp")
	if err != nil {
		t.Fatalf("PublicObjectURL() error = %v", err)
	}
	want := "https://chat-public-1450770193.cos.ap-guangzhou.myqcloud.com/avatars/alice.webp"
	if got != want {
		t.Fatalf("PublicObjectURL() = %q, want %q", got, want)
	}
}

func TestPresignTemporaryReadURLUsesTemporaryBucketHostname(t *testing.T) {
	cfg := config.StorageConfig{
		Provider:        "s3",
		Endpoint:        "https://cos.ap-guangzhou.myqcloud.com",
		Region:          "ap-guangzhou",
		AccessKeyID:     "test-secret-id",
		SecretAccessKey: "test-secret-key",
		ForcePathStyle:  false,
		Buckets: config.StorageBucketsConfig{
			Public:    "chat-public-1450770193",
			Private:   "chat-private-1450770193",
			Temporary: "chat-temporary-1450770193",
		},
		AssetHostnames: config.StorageAssetHostnamesConfig{
			Public:    "chat-public-1450770193.cos.ap-guangzhou.myqcloud.com",
			Private:   "chat-private-1450770193.cos.ap-guangzhou.myqcloud.com",
			Temporary: "chat-temporary-1450770193.cos.ap-guangzhou.myqcloud.com",
		},
	}
	client, err := New(context.Background(), cfg)
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}

	got, _, err := client.PresignTemporaryReadURL(
		context.Background(),
		"temporary-files/example.webp",
		15*time.Minute,
	)
	if err != nil {
		t.Fatalf("PresignTemporaryReadURL() error = %v", err)
	}
	parsed, err := url.Parse(got)
	if err != nil {
		t.Fatalf("parse presigned URL: %v", err)
	}
	if parsed.Hostname() != cfg.AssetHostnames.Temporary {
		t.Fatalf("presigned hostname = %q, want %q", parsed.Hostname(), cfg.AssetHostnames.Temporary)
	}
	if parsed.Path != "/temporary-files/example.webp" {
		t.Fatalf("presigned path = %q", parsed.Path)
	}
	if strings.TrimSpace(parsed.Query().Get("X-Amz-Signature")) == "" {
		t.Fatalf("presigned URL has no signature: %s", got)
	}
}
