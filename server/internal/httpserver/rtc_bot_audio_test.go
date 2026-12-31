package httpserver

import (
	"testing"
	"time"

	"github.com/livekit/mediatransportutil/pkg/pacer"
	"github.com/pion/rtp"
	"github.com/pion/rtp/codecs"
)

func TestRTCBotPacingPreservesRTP(t *testing.T) {
	factory := pacer.NewPacerFactory(pacer.LeakyBucketPacer, pacer.WithSendInterval(5*time.Millisecond), pacer.WithBitrate(rtcBotPacingBitrate(nil)), pacer.WithMaxLatency(50*time.Millisecond))
	p, err := factory.NewPacer()
	if err != nil {
		t.Fatal(err)
	}
	p.Start()
	defer p.Stop()
	arrived := make(chan *rtp.Packet, 40)
	for i := 0; i < 40; i++ {
		header := &rtp.Header{Version: 2, SequenceNumber: uint16(100 + i), Timestamp: uint32(90000 + i/4*3000), Marker: i%4 == 3}
		payload := []byte{0x7c, byte(i), 0x80}
		p.Enqueue(&pacer.Packet{Header: header, Payload: payload, Writer: func(h *rtp.Header, data []byte) (int, error) {
			arrived <- &rtp.Packet{Header: *h, Payload: append([]byte(nil), data...)}
			return h.MarshalSize() + len(data), nil
		}})
	}
	deadline := time.NewTimer(3 * time.Second)
	defer deadline.Stop()
	for i := 0; i < 40; i++ {
		select {
		case packet := <-arrived:
			if packet.SequenceNumber != uint16(100+i) || packet.Timestamp != uint32(90000+i/4*3000) || packet.Marker != (i%4 == 3) || len(packet.Payload) != 3 || packet.Payload[1] != byte(i) {
				t.Fatalf("pacing changed media or packet order at %d: %+v", i, packet)
			}
		case <-deadline.C:
			t.Fatal("pacing dropped or failed to send queued RTP")
		}
	}
}

func TestRTCBotAudioDTX(t *testing.T) {
	for _, dtx := range []bool{false, true} {
		packetizer := rtp.NewPacketizer(1200, 111, 1, &codecs.OpusPayloader{}, rtp.NewFixedSequencer(100), 48000)
		var last *rtp.Packet
		lastOrdinal, sent, suppressed, active := 0, 0, 0, 0
		for ordinal := 0; ordinal < 200; ordinal++ {
			data := rtcBotAudioPayload(0, ordinal, []byte{0x78, 0x11}, dtx)
			packets := packetizer.Packetize(data, 960)
			if len(data) == 0 {
				suppressed++
				if len(packets) != 0 {
					t.Fatal("DTX silence must not emit RTP")
				}
				continue
			}
			if len(packets) != 1 {
				t.Fatalf("got %d packets for one Opus frame", len(packets))
			}
			current := packets[0]
			if last != nil {
				if current.SequenceNumber != last.SequenceNumber+1 {
					t.Fatal("DTX introduced a sequence gap and would trigger NACK")
				}
				if current.Timestamp-last.Timestamp != uint32(ordinal-lastOrdinal)*960 {
					t.Fatal("DTX compressed the audio timeline")
				}
			}
			if len(data) == 2 {
				active++
			}
			last, lastOrdinal = current, ordinal
			sent++
		}
		if active != 50 {
			t.Fatalf("25%% speaking ratio changed: %d active frames", active)
		}
		if dtx && (sent != 57 || suppressed != 143) {
			t.Fatalf("unexpected DTX rate: %d sent, %d suppressed", sent, suppressed)
		}
		if !dtx && (sent != 200 || suppressed != 0) {
			t.Fatal("continuous baseline workload changed")
		}
	}
}
