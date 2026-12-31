package httpserver

import (
	"context"

	"app/internal/infrastructure/uimedia"
)

var uiResourceClient = uimedia.NewHTTPClient()

// Test adapter for the real infrastructure downloader; policy lives below HTTP.
func downloadUIResource(ctx context.Context, source string, maxBytes int64) ([]byte, error) {
	content, err := (uimedia.Resources{Client: uiResourceClient}).Download(ctx, source, maxBytes)
	return content, mapUIFailure(err)
}
