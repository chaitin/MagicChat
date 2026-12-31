package httpserver

import (
	"context"
	"encoding/binary"
	"fmt"
	"time"

	"github.com/google/uuid"
	lk "github.com/livekit/protocol/livekit"
	lksdk "github.com/livekit/server-sdk-go/v2"
	"github.com/pion/webrtc/v4"
)

// Two real spatial layers under one publication. The SFU must select the
// requested layer; changing labels on a single-layer stream cannot save bytes.
func (g *rtcBotGroup) publishLayoutCamera(ctx context.Context, room *lksdk.Room, index int, counter *rtcBotCounters, high [][]byte) error {
	id := uuid.NewString()
	codec := webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeVP9, ClockRate: 90000, SDPFmtpLine: "profile-id=0"}
	layers := []*lk.VideoLayer{
		{Quality: lk.VideoQuality_LOW, Width: 320, Height: 180, Bitrate: 60000},
		{Quality: lk.VideoQuality_HIGH, Width: g.videoWidth, Height: g.videoHeight, Bitrate: map[uint32]uint32{360: 300000, 720: 750000, 1080: 480000}[g.videoHeight]},
	}
	tracks := make([]*lksdk.LocalTrack, 0, 2)
	for _, layer := range layers {
		track, err := lksdk.NewLocalTrack(codec, lksdk.WithSimulcast(id, layer))
		if err != nil {
			return err
		}
		tracks = append(tracks, track)
	}
	if _, err := room.LocalParticipant.PublishSimulcastTrack(tracks, &lksdk.TrackPublicationOptions{Source: lk.TrackSource_CAMERA}); err != nil {
		return err
	}
	for i, track := range tracks {
		samples := g.thumbnail
		if i == 1 {
			samples = high
		}
		g.writers.Add(1)
		go func(i int, track *lksdk.LocalTrack, samples [][]byte) {
			defer g.writers.Done()
			defer track.Close()
			fps := 15
			if i == 0 {
				fps = 5
			}
			interval := time.Second / time.Duration(fps)
			ticker := time.NewTicker(interval)
			defer ticker.Stop()
			start := time.Now()
			clock := &rtcBotSampleClock{}
			ordinal := 0
			reported := false
			for {
				select {
				case <-ctx.Done():
					return
				case scheduled := <-ticker.C:
					data := samples[ordinal%len(samples)]
					sample, corrected := clock.sample(data, interval, scheduled.Sub(start), codec.ClockRate)
					if corrected {
						counter.TimestampCorrections.Add(1)
					}
					if err := track.WriteSample(sample, nil); err != nil {
						counter.WriteErrors.Add(1)
						if !reported {
							fmt.Printf("layout video write failed bot=%d layer=%d type=%T", index, i, err)
							reported = true
						}
					}
					if i == 1 {
						counter.VideoFrames.Add(1)
					}
					counter.VideoBytes.Add(int64(len(data)))
					ordinal++
				}
			}
		}(i, track, samples)
	}
	return nil
}

// Validate IVF framing before passing compressed VP9 frames to the RTP payloader.
func rtcVP9Frames(raw []byte) ([][]byte, error) {
	if len(raw) < 32 || string(raw[:4]) != "DKIF" || string(raw[8:12]) != "VP90" {
		return nil, fmt.Errorf("invalid VP9 IVF header")
	}
	var frames [][]byte
	for pos := 32; pos < len(raw); {
		if len(raw)-pos < 12 {
			return nil, fmt.Errorf("truncated IVF frame header")
		}
		size := int(binary.LittleEndian.Uint32(raw[pos : pos+4]))
		pos += 12
		if size <= 0 || size > len(raw)-pos {
			return nil, fmt.Errorf("invalid IVF frame size")
		}
		frames = append(frames, raw[pos:pos+size])
		pos += size
	}
	if len(frames) == 0 {
		return nil, fmt.Errorf("empty IVF clip")
	}
	return frames, nil
}
