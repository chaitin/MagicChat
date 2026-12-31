//go:build rtc_fixture_codecs

package httpserver

import (
	"fmt"
	"sync"
	"testing"

	lksdk "github.com/livekit/server-sdk-go/v2"
	"github.com/pion/webrtc/v4"
)

var rtcBotFixtureCodecs = sync.OnceValues(func() ([]webrtc.RTPCodecParameters, error) {
	// Derive the exact codec parameters, RTX pairings and RTCP capabilities from
	// Pion's registered defaults instead of changing the media's RTP semantics.
	pc, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		return nil, err
	}
	defer pc.Close()
	var selected []webrtc.RTPCodecParameters
	for _, kind := range []webrtc.RTPCodecType{webrtc.RTPCodecTypeAudio, webrtc.RTPCodecTypeVideo} {
		transceiver, err := pc.AddTransceiverFromKind(kind)
		if err != nil {
			return nil, err
		}
		for _, codec := range transceiver.Sender().GetParameters().Codecs {
			switch codec.PayloadType {
			case 111, 98, 99, 102, 103, 106, 107:
				selected = append(selected, codec)
			}
		}
	}
	if len(selected) != 7 {
		return nil, fmt.Errorf("expected Opus, VP9 profile 0, two baseline H264 profiles and their RTX pairs; got %d", len(selected))
	}
	return selected, nil
})

func rtcBotCodecOptions(profile string) ([]lksdk.ConnectOption, error) {
	if profile == "" || profile == "default" {
		return nil, nil
	}
	if profile != "fixture" {
		return nil, fmt.Errorf("unknown codec profile")
	}
	codecs, err := rtcBotFixtureCodecs()
	if err != nil {
		return nil, err
	}
	return []lksdk.ConnectOption{lksdk.WithRTPCodecParameters(codecs)}, nil
}

func TestRTCBotFixedCodecsPreserveFeedbackAndRTX(t *testing.T) {
	codecs, err := rtcBotFixtureCodecs()
	if err != nil {
		t.Fatal(err)
	}
	byPT := map[webrtc.PayloadType]webrtc.RTPCodecParameters{}
	for _, codec := range codecs {
		byPT[codec.PayloadType] = codec
	}
	for _, pt := range []webrtc.PayloadType{102, 106} {
		primary := byPT[pt]
		if primary.MimeType != webrtc.MimeTypeH264 {
			t.Fatal("H264 missing")
		}
		feedback := map[string]bool{}
		for _, f := range primary.RTCPFeedback {
			feedback[f.Type+"/"+f.Parameter] = true
		}
		for _, key := range []string{"goog-remb/", "ccm/fir", "nack/", "nack/pli"} {
			if !feedback[key] {
				t.Fatalf("feedback removed: %s", key)
			}
		}
		repair := byPT[pt+1]
		if repair.MimeType != webrtc.MimeTypeRTX || repair.SDPFmtpLine != fmt.Sprintf("apt=%d", pt) {
			t.Fatal("RTX pairing changed")
		}
	}
	if byPT[111].ClockRate != 48000 || byPT[111].Channels != 2 {
		t.Fatal("Opus format changed")
	}
}
