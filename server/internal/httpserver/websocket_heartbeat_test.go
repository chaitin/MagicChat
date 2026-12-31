package httpserver

import (
	"testing"

	"app/internal/realtime"
)

func TestClientWebSocketHeartbeat(t *testing.T) {
	s := &Server{}
	r := realtime.Envelope{V: realtime.ProtocolV2, Kind: realtime.KindRequest, Method: "system.ping", ID: "probe-1"}
	ack := s.handleRealtimeRequest("user", r)
	if ack.Kind != realtime.KindResponse || ack.ReplyTo != r.ID || ack.OK == nil || !*ack.OK || string(ack.Payload) != "{}" {
		t.Fatalf("心跳应答不匹配: %+v", ack)
	}
	r.Method = "system.other"
	if got := s.handleRealtimeRequest("user", r); got.Error == nil || got.Error.Code != "unknown_method" {
		t.Fatalf("未知方法不应作为心跳处理: %+v", got)
	}
}
