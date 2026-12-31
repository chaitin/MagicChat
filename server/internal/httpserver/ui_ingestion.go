package httpserver

import (
	"context"

	"app/internal/uimessage"
)

func (s *Server) acquireUIIngestion(ctx context.Context, appID string, body uimessage.Body) (func(), error) {
	release, err := s.uiMessages().AcquireIngestion(ctx, appID, body)
	return release, mapUIFailure(err)
}
