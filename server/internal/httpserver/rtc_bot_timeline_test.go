package httpserver

import (
	"testing"
	"time"

	lksdk "github.com/livekit/server-sdk-go/v2"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"
)

// Keep the media clock tied to elapsed monotonic time even when Go's ticker
// drops a scheduled tick. Submission rate and max scheduling delay are still
// measured independently; this does not replay missed frames as a burst.
func rtcBotTimedSample(data []byte, duration, elapsed time.Duration, rate uint32) media.Sample {
	// Quantize to capture slots. SDK WriteSample enforces Duration as the
	// minimum timestamp step; feeding scheduler jitter directly can push its
	// clock ahead and make the next otherwise monotonic sample look reordered.
	slot := uint64((elapsed + duration/2) / duration)
	step := (uint64(duration)*uint64(rate) + uint64(time.Second)/2) / uint64(time.Second)
	ticks := slot * step
	return media.Sample{Data: data, Duration: duration, PacketTimestamp: (1 << 30) + uint32(ticks)}
}

type rtcBotSampleClock struct {
	last        uint32
	initialized bool
}

func (c *rtcBotSampleClock) sample(data []byte, duration, elapsed time.Duration, rate uint32) (media.Sample, bool) {
	sample := rtcBotTimedSample(data, duration, elapsed, rate)
	step := uint32((uint64(duration)*uint64(rate) + uint64(time.Second)/2) / uint64(time.Second))
	delta := sample.PacketTimestamp - c.last
	corrected := c.initialized && (delta < step || delta > 1<<31)
	if corrected {
		sample.PacketTimestamp = c.last + step
	}
	c.last, c.initialized = sample.PacketTimestamp, true
	return sample, corrected
}

func TestRTCBotTimelinePreservesClockAcrossSchedulingGap(t *testing.T) {
	// Inspect actual encrypted/decrypted loopback RTP written by SDK LocalTrack.
	// A 200ms scheduler gap must advance media time without creating missing
	// sequence numbers that would generate artificial NACKs.
	sender, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	defer sender.Close()
	receiver, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	defer receiver.Close()
	track, err := lksdk.NewLocalTrack(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus, ClockRate: 48000, Channels: 2})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = sender.AddTrack(track); err != nil {
		t.Fatal(err)
	}
	packets := make(chan *rtp.Packet, 5)
	receiver.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		for i := 0; i < 5; i++ {
			p, _, err := track.ReadRTP()
			if err != nil {
				return
			}
			packets <- p
		}
	})
	connected := make(chan struct{})
	sender.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		if state == webrtc.PeerConnectionStateConnected {
			select {
			case <-connected:
			default:
				close(connected)
			}
		}
	})
	offer, err := sender.CreateOffer(nil)
	if err != nil {
		t.Fatal(err)
	}
	gathered := webrtc.GatheringCompletePromise(sender)
	if err = sender.SetLocalDescription(offer); err != nil {
		t.Fatal(err)
	}
	select {
	case <-gathered:
	case <-time.After(5 * time.Second):
		t.Fatal("sender ICE gathering timed out")
	}
	if err = receiver.SetRemoteDescription(*sender.LocalDescription()); err != nil {
		t.Fatal(err)
	}
	answer, err := receiver.CreateAnswer(nil)
	if err != nil {
		t.Fatal(err)
	}
	gathered = webrtc.GatheringCompletePromise(receiver)
	if err = receiver.SetLocalDescription(answer); err != nil {
		t.Fatal(err)
	}
	select {
	case <-gathered:
	case <-time.After(5 * time.Second):
		t.Fatal("receiver ICE gathering timed out")
	}
	if err = sender.SetRemoteDescription(*receiver.LocalDescription()); err != nil {
		t.Fatal(err)
	}
	select {
	case <-connected:
	case <-time.After(5 * time.Second):
		t.Fatal("loopback did not connect")
	}
	clock := &rtcBotSampleClock{}
	for i, elapsed := range []time.Duration{24 * time.Millisecond, 24 * time.Millisecond, 61 * time.Millisecond, 260 * time.Millisecond, 278 * time.Millisecond} {
		sample, corrected := clock.sample([]byte{0xf8, 0xff, 0xfe}, 20*time.Millisecond, elapsed, 48000)
		if corrected != (i == 1) {
			t.Fatalf("unexpected clock correction at sample %d", i)
		}
		if err = track.WriteSample(sample, nil); err != nil {
			t.Fatal(err)
		}
	}
	var got []*rtp.Packet
	for i := 0; i < 5; i++ {
		select {
		case p := <-packets:
			got = append(got, p)
		case <-time.After(5 * time.Second):
			t.Fatal("timed media did not arrive")
		}
	}
	for i := 1; i < 5; i++ {
		if got[i].SequenceNumber != got[i-1].SequenceNumber+1 {
			t.Fatal("scheduler gap caused a sequence gap")
		}
	}
	for i, expected := range []uint32{960, 960, 9600, 960} {
		if delta := got[i+1].Timestamp - got[i].Timestamp; delta != expected {
			t.Fatalf("media clock step %d: got %d, want %d", i, delta, expected)
		}
	}
}

func TestRTCBotTimelineMaintainsNinetyKilohertzFrameClock(t *testing.T) {
	// Integer conversion must not lose one tick per frame for 1s/30, nor
	// overflow at the supported one-hour steady duration.
	for _, elapsed := range []time.Duration{time.Second / 30, time.Second, 3600 * time.Second} {
		sample := rtcBotTimedSample(nil, time.Second/30, elapsed, 90000)
		slots := uint64((elapsed + (time.Second/30)/2) / (time.Second / 30))
		expected := uint32(1<<30) + uint32(slots*3000)
		if sample.PacketTimestamp != expected {
			t.Fatal("video timestamp conversion changed")
		}
	}
}
