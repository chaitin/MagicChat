package httpserver

import (
	"testing"

	"github.com/pion/rtp"
)

func TestRTCBotPayloadCountMatchesRTP(t *testing.T) {
	for _, csrcs := range []int{0, 3, 15} {
		for _, payloadSize := range []int{0, 3, 1200} {
			for _, padding := range []byte{0, 1, 16} {
				for _, extension := range []int{0, 3, 40} {
					packet := rtp.Packet{Header: rtp.Header{Version: 2, CSRC: make([]uint32, csrcs), Padding: padding > 0}, Payload: make([]byte, payloadSize), PaddingSize: padding}
					if extension > 0 {
						if err := packet.Header.SetExtension(1, make([]byte, extension)); err != nil {
							t.Fatal(err)
						}
					}
					raw, err := packet.Marshal()
					if err != nil {
						t.Fatal(err)
					}
					var decoded rtp.Packet
					if err = decoded.Unmarshal(raw); err != nil {
						t.Fatal(err)
					}
					actual, err := rtcBotRTPPayloadSize(raw)
					if err != nil || actual != len(decoded.Payload) {
						t.Fatalf("count=%d error=%v want=%d", actual, err, len(decoded.Payload))
					}
				}
			}
		}
	}
}

func TestRTCBotPayloadCountRejectsTruncation(t *testing.T) {
	valid := []byte{0x90, 96, 0, 1, 0, 0, 0, 1, 0, 0, 0, 2, 0xbe, 0xde, 0, 1, 0, 0, 0, 0}
	for length := 0; length < len(valid); length++ {
		if _, err := rtcBotRTPPayloadSize(valid[:length]); err == nil {
			t.Fatalf("accepted truncated header length %d", length)
		}
	}
	for _, raw := range [][]byte{
		{0x40, 96, 0, 1, 0, 0, 0, 1, 0, 0, 0, 2},
		{0xa0, 96, 0, 1, 0, 0, 0, 1, 0, 0, 0, 2, 0},
		{0xa0, 96, 0, 1, 0, 0, 0, 1, 0, 0, 0, 2, 2},
		{0x8f, 96, 0, 1, 0, 0, 0, 1, 0, 0, 0, 2},
	} {
		if _, err := rtcBotRTPPayloadSize(raw); err == nil {
			t.Fatal("accepted invalid header/padding")
		}
	}
}

func BenchmarkRTCBotReceiveCount(b *testing.B) {
	packet := rtp.Packet{Header: rtp.Header{Version: 2, CSRC: []uint32{1, 2}}, Payload: make([]byte, 1200)}
	if err := packet.Header.SetExtension(1, []byte{1, 2, 3}); err != nil {
		b.Fatal(err)
	}
	raw, err := packet.Marshal()
	if err != nil {
		b.Fatal(err)
	}
	b.Run("parsed", func(b *testing.B) {
		var decoded rtp.Packet
		b.ReportAllocs()
		for i := 0; i < b.N; i++ {
			if err := decoded.Unmarshal(raw); err != nil {
				b.Fatal(err)
			}
		}
	})
	b.Run("fast", func(b *testing.B) {
		b.ReportAllocs()
		for i := 0; i < b.N; i++ {
			if _, err := rtcBotRTPPayloadSize(raw); err != nil {
				b.Fatal(err)
			}
		}
	})
}
