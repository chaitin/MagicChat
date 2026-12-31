package httpserver

import (
	"context"
	"net/http"
	"net/url"
	"strings"
	"time"

	"app/internal/realtime"

	"github.com/gorilla/websocket"
	"github.com/labstack/echo/v4"
)

var clientWebSocketUpgrader = websocket.Upgrader{
	CheckOrigin: allowClientWebSocketOrigin,
}

func (s *Server) clientWebSocket(c echo.Context) error {
	return s.serveClientSocket(c, realtime.ProtocolVersion)
}

func (s *Server) clientWebSocketV2(c echo.Context) error {
	return s.serveClientSocket(c, realtime.ProtocolV2)
}

func (s *Server) serveClientSocket(c echo.Context, version int) error {
	user, ok := currentUser(c)
	if !ok {
		return failure(c, http.StatusUnauthorized, "unauthorized", "未登录")
	}

	socket, err := clientWebSocketUpgrader.Upgrade(c.Response().Writer, c.Request(), nil)
	if err != nil {
		return err
	}

	conn := realtime.NewWebSocketConnection(user.ID, socket, s.realtime, s.handleRealtimeRequest)
	conn.ProtocolVersion = version
	// Do not expose the connection to publishers before its first frame is queued.
	conn.Enqueue(realtime.NewEvent(realtime.EventSystemReady, map[string]any{}))
	becameOnline := s.realtime.Register(conn)
	if becameOnline {
		s.publishUserPresenceUpdated(user.ID, true, nil)
	}

	conn.Serve()

	if s.realtime.Unregister(conn) {
		lastOnlineAt := time.Now().UTC()
		s.recordUserPong(user.ID, lastOnlineAt)
		s.publishUserPresenceUpdated(user.ID, false, &lastOnlineAt)
	}

	return nil
}

func (s *Server) handleRealtimeRequest(userID string, request realtime.Envelope) realtime.Envelope {
	// 浏览器不能观察控制帧。只在原连接上应答，不广播、不写在线状态。
	if request.V == realtime.ProtocolV2 && request.Method == "system.ping" {
		return realtime.NewResponse(request.ID, struct{}{})
	}
	if strings.TrimSpace(request.Method) == methodConversationStatus {
		return s.handleConversationStatus(userID, "user", request)
	}
	return realtime.NewErrorResponse(request.ID, "unknown_method", "未知实时方法")
}

func (s *Server) recordUserPong(userID string, at time.Time) {
	if s.accounts != nil {
		_ = s.accounts.RecordOnlineActivity(context.Background(), userID, at)
	}
}

func formatOptionalTime(value *time.Time) *string {
	if value == nil {
		return nil
	}

	formatted := value.UTC().Format(time.RFC3339)
	return &formatted
}

func allowClientWebSocketOrigin(r *http.Request) bool {
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin == "" {
		return true
	}

	originURL, err := url.Parse(origin)
	if err != nil {
		return false
	}
	if strings.EqualFold(originURL.Host, r.Host) {
		return true
	}

	return isLocalhost(originURL.Hostname()) && isLocalhost(hostnameWithoutPort(r.Host))
}

func isLocalhost(host string) bool {
	return host == "localhost" || host == "127.0.0.1" || host == "::1"
}

func hostnameWithoutPort(host string) string {
	if parsedURL, err := url.Parse("//" + host); err == nil {
		return parsedURL.Hostname()
	}

	return host
}
