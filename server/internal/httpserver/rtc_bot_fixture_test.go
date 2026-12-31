package httpserver

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime/metrics"
	"strconv"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
	"github.com/livekit/mediatransportutil/pkg/pacer"
	lk "github.com/livekit/protocol/livekit"
	lksdk "github.com/livekit/server-sdk-go/v2"
	"github.com/livekit/server-sdk-go/v2/pkg/oggreader"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media/h264reader"
)

// Test-binary-only control over Go media robots. All media identities still pass
// through production business admission, activation and the signaling gateway.
type rtcBotAudioReception struct {
	Packets    atomic.Int64
	LastUnixMS atomic.Int64
}

type rtcBotCounters struct {
	DesiredAudioSubscriptions                                             atomic.Int64
	AudioByPublisher                                                      sync.Map
	VideoFrames, VideoBytes, AudioPackets, ReceivedPackets, ReceivedBytes atomic.Int64
	WriteErrors, MaxSendDelayUS                                           atomic.Int64
	TimestampCorrections                                                  atomic.Int64
	ReceivedVideoPackets, ReceivedAudioPackets                            atomic.Int64
	VideoSubscriptions, AudioSubscriptions                                atomic.Int64
	AudioBytes, AudioSuppressed                                           atomic.Int64
	VideoPacketsByTrack                                                   sync.Map
}

type rtcBotGroup struct {
	thumbnail               [][]byte
	videoWidth, videoHeight uint32
	mu                      sync.Mutex
	busy                    bool
	rooms                   []*lksdk.Room
	counters                []*rtcBotCounters
	cancel                  context.CancelFunc
	writers                 sync.WaitGroup
	identities              sync.Map
	readBufferBytes         int
	fastCount               bool
	singlePC                bool
	audioStart              time.Time
	joinConcurrency         int
}

type rtcBotSocketBuffers struct {
	Supported bool `json:"supported"`
	Sockets   int  `json:"sockets"`
	MinBytes  int  `json:"min_bytes"`
	MaxBytes  int  `json:"max_bytes"`
	Errors    int  `json:"errors"`
}

type rtcBotAPI struct {
	fixture         *rtcMediaFixture
	url, livekitURL string
	client          *http.Client
	cookies         []*http.Cookie
	ctx             context.Context
	dutIdentity     func(context.Context, string) (string, error)
}

func rtcBotProcessCPU() float64 {
	var usage syscall.Rusage
	if syscall.Getrusage(syscall.RUSAGE_SELF, &usage) != nil {
		return -1
	}
	return float64(usage.Utime.Sec+usage.Stime.Sec) + float64(usage.Utime.Usec+usage.Stime.Usec)/1e6
}

func rtcBotRuntimeStats() map[string]any {
	names := []string{"/gc/gomemlimit:bytes", "/gc/heap/live:bytes", "/gc/cycles/total:gc-cycles", "/memory/classes/heap/objects:bytes", "/memory/classes/heap/released:bytes", "/memory/classes/heap/stacks:bytes", "/memory/classes/total:bytes", "/cpu/classes/gc/total:cpu-seconds"}
	samples := make([]metrics.Sample, len(names))
	for i, name := range names {
		samples[i].Name = name
	}
	metrics.Read(samples)
	result := make(map[string]any, len(samples))
	for _, sample := range samples {
		switch sample.Value.Kind() {
		case metrics.KindUint64:
			result[sample.Name] = sample.Value.Uint64()
		case metrics.KindFloat64:
			result[sample.Name] = sample.Value.Float64()
		}
	}
	return result
}

// Count payload bytes without constructing a second RTP packet. Pion has
// already authenticated and parsed the packet before TrackRemote.Read.
func rtcBotRTPPayloadSize(raw []byte) (int, error) {
	if len(raw) < 12 || raw[0]>>6 != 2 {
		return 0, fmt.Errorf("invalid RTP header")
	}
	header := 12 + int(raw[0]&15)*4
	if header > len(raw) {
		return 0, fmt.Errorf("truncated RTP CSRC")
	}
	if raw[0]&16 != 0 {
		if header+4 > len(raw) {
			return 0, fmt.Errorf("truncated RTP extension")
		}
		header += 4 + int(binary.BigEndian.Uint16(raw[header+2:header+4]))*4
		if header > len(raw) {
			return 0, fmt.Errorf("truncated RTP extension body")
		}
	}
	payload := len(raw) - header
	if raw[0]&32 != 0 {
		padding := int(raw[len(raw)-1])
		if padding == 0 || padding > payload {
			return 0, fmt.Errorf("invalid RTP padding")
		}
		payload -= padding
	}
	return payload, nil
}

// Match Opus DTX's sparse comfort updates without creating RTP sequence gaps.
// An empty sample advances the RTP timestamp, but emits no packet.
func rtcBotAudioPayload(index, ordinal int, encoded []byte, dtx bool) []byte {
	if (index+ordinal/50)%4 == 0 {
		return encoded
	}
	if dtx && ordinal%20 != 0 {
		return nil
	}
	return []byte{0xf8, 0xff, 0xfe}
}

func rtcBotPacingBitrate(frames [][]byte) int {
	bytes := 0
	for _, frame := range frames {
		bytes += len(frame)
	}
	// Thirty fps clip average plus 50% headroom for keyframes, RTP headers,
	// RTCP and the independently scheduled Opus track.
	return max(500_000, bytes*8*30*3/(max(1, len(frames))*2))
}

func rtcH264Frames(raw []byte) ([][]byte, error) {
	reader, err := h264reader.NewReader(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	var frames [][]byte
	var frame []byte
	hasSlice := false
	for {
		nal, err := reader.NextNAL()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		if int(nal.UnitType) == 9 && hasSlice { // access unit delimiter
			frames = append(frames, frame)
			frame, hasSlice = nil, false
		}
		frame = append(frame, 0, 0, 0, 1)
		frame = append(frame, nal.Data...)
		hasSlice = hasSlice || int(nal.UnitType) == 1 || int(nal.UnitType) == 5
	}
	if hasSlice {
		frames = append(frames, frame)
	}
	if len(frames) < 30 {
		return nil, fmt.Errorf("H264 clip needs at least 30 complete access units, got %d", len(frames))
	}
	return frames, nil
}

func rtcOpusPackets(raw []byte) ([][]byte, error) {
	reader, _, err := oggreader.NewOggReader(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	var packets [][]byte
	for {
		packet, err := reader.ReadPacket()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		duration, err := oggreader.ParsePacketDuration(packet)
		if err != nil || duration != 20*time.Millisecond {
			return nil, fmt.Errorf("expected 20ms Opus packets, got %s: %v", duration, err)
		}
		packets = append(packets, packet)
	}
	if len(packets) == 0 {
		return nil, fmt.Errorf("empty Opus clip")
	}
	return packets, nil
}

func (g *rtcBotGroup) stop() {
	g.mu.Lock()
	cancel, rooms := g.cancel, g.rooms
	g.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	g.writers.Wait()
	for _, room := range rooms {
		room.Disconnect()
	}
	g.mu.Lock()
	g.cancel, g.rooms = nil, nil
	g.mu.Unlock()
}

func rtcBotRequest(ctx context.Context, f *rtcBotAPI, user int, method, path string, body any) (map[string]any, error) {
	caller, err := f.fixture.nativeClient(user, fmt.Sprintf("load-bot-%d", user))
	if err != nil {
		return nil, err
	}
	command := map[string]any{}
	if body != nil {
		raw, _ := json.Marshal(body)
		if err := json.Unmarshal(raw, &command); err != nil {
			return nil, err
		}
	} else {
		command = nil
	}
	return caller.request(ctx, method, path, command)
}

func registerRTCBotFixture(t *testing.T, f *rtcMediaFixture, router *echo.Echo, dir string) {
	api := &rtcBotAPI{fixture: f, url: f.server.URL, livekitURL: f.livekitURL, client: f.server.Client(), cookies: f.cookies, ctx: f.ctx}
	api.dutIdentity = func(ctx context.Context, session string) (string, error) {
		var dut struct{ Identity string }
		err := f.remoteDB.WithContext(ctx).Table("rtc_connections c").Select("c.identity").Joins("JOIN principals p ON p.id=c.principal_id").Where("c.session_id=? AND p.subject=? AND c.status<>'left'", session, f.users[0].ID).Scan(&dut).Error
		return dut.Identity, err
	}
	if os.Getenv("LIVEKIT_BROWSER_BOT_PROCESS") == "separate" {
		registerRTCBotWorkerProxy(t, api, router, dir)
		return
	}
	registerRTCBotHandlers(t, api, router, dir)
}

func registerRTCBotHandlers(t *testing.T, f *rtcBotAPI, router *echo.Echo, dir string) {
	t.Helper()
	video := map[string][][]byte{}
	for _, quality := range []string{"360p", "720p", "1080p"} {
		raw, err := os.ReadFile(filepath.Join(dir, quality+".h264"))
		if err != nil {
			t.Fatal(err)
		}
		video[quality], err = rtcH264Frames(raw)
		if err != nil {
			t.Fatal(err)
		}
	}
	if os.Getenv("LIVEKIT_BROWSER_VIDEO_PROFILE") == "layout" {
		for _, quality := range []string{"360p", "720p", "1080p"} {
			raw, err := os.ReadFile(filepath.Join(dir, quality+".ivf"))
			if err != nil {
				t.Fatal(err)
			}
			video[quality], err = rtcVP9Frames(raw)
			if err != nil {
				t.Fatal(err)
			}
		}
	}

	var thumbnail [][]byte
	if os.Getenv("LIVEKIT_BROWSER_VIDEO_PROFILE") == "layout" {
		raw, err := os.ReadFile(filepath.Join(dir, "thumbnail.ivf"))
		if err != nil {
			t.Fatal(err)
		}
		thumbnail, err = rtcVP9Frames(raw)
		if err != nil {
			t.Fatal(err)
		}
	}

	raw, err := os.ReadFile(filepath.Join(dir, "audio.ogg"))
	if err != nil {
		t.Fatal(err)
	}
	audio, err := rtcOpusPackets(raw)
	if err != nil {
		t.Fatal(err)
	}
	bufferKiB := 0
	if value := os.Getenv("LIVEKIT_BROWSER_BOT_UDP_READ_BUFFER_KIB"); value != "" {
		bufferKiB, err = strconv.Atoi(value)
		if err != nil || bufferKiB < 0 || bufferKiB > 4096 {
			t.Fatal("robot UDP read buffer must be 0–4096 KiB")
		}
	}
	pcMode := os.Getenv("LIVEKIT_BROWSER_BOT_PEER_CONNECTION")
	if pcMode != "" && pcMode != "dual" && pcMode != "single" {
		t.Fatal("robot peer connection mode must be dual or single")
	}
	joinConcurrency := 1
	if value := os.Getenv("LIVEKIT_BROWSER_BOT_JOIN_CONCURRENCY"); value != "" {
		var err error
		joinConcurrency, err = strconv.Atoi(value)
		if err != nil || joinConcurrency < 1 || joinConcurrency > 8 {
			t.Fatal("robot join concurrency must be 1–8")
		}
	}
	group := &rtcBotGroup{thumbnail: thumbnail, readBufferBytes: bufferKiB * 1024, fastCount: os.Getenv("LIVEKIT_BROWSER_BOT_RTP_COUNT") == "fast", singlePC: pcMode == "single", joinConcurrency: joinConcurrency}
	t.Cleanup(group.stop)
	router.GET("/__rtc-test/bots/stats", func(c echo.Context) error {
		group.mu.Lock()
		defer group.mu.Unlock()
		rows := []map[string]any{}
		connected := 0
		for _, room := range group.rooms {
			if room.ConnectionState() == lksdk.ConnectionStateConnected {
				connected++
			}
		}
		for i, counter := range group.counters {
			if counter == nil {
				continue
			}
			tracks := map[string]int64{}
			counter.VideoPacketsByTrack.Range(func(key, value any) bool {
				tracks[key.(string)] = value.(*atomic.Int64).Load()
				return true
			})
			audioReception := map[string]any{}
			counter.AudioByPublisher.Range(func(key, value any) bool {
				v := value.(*rtcBotAudioReception)
				publisher, ok := group.identities.Load(key)
				if ok {
					audioReception[strconv.Itoa(publisher.(int))] = map[string]int64{"packets": v.Packets.Load(), "last_unix_ms": v.LastUnixMS.Load()}
				}
				return true
			})
			rows = append(rows, map[string]any{"bot": i + 1, "video_frames": counter.VideoFrames.Load(), "video_bytes": counter.VideoBytes.Load(), "audio_packets": counter.AudioPackets.Load(), "audio_bytes": counter.AudioBytes.Load(), "audio_suppressed": counter.AudioSuppressed.Load(), "received_packets": counter.ReceivedPackets.Load(), "received_bytes": counter.ReceivedBytes.Load(), "received_video_packets": counter.ReceivedVideoPackets.Load(), "received_audio_packets": counter.ReceivedAudioPackets.Load(), "video_subscriptions": counter.VideoSubscriptions.Load(), "audio_subscriptions": counter.DesiredAudioSubscriptions.Load(), "audio_tracks_seen": counter.AudioSubscriptions.Load(), "audio_by_publisher": audioReception, "video_packets_by_track": tracks, "write_errors": counter.WriteErrors.Load(), "timestamp_corrections": counter.TimestampCorrections.Load(), "max_send_delay_us": counter.MaxSendDelayUS.Load()})
		}
		buffers := rtcBotUDPReadBuffers(group.readBufferBytes)
		sceneIdentities := map[string]int{}
		group.identities.Range(func(identity, ordinal any) bool {
			sceneIdentities[identity.(string)] = ordinal.(int)
			return true
		})
		return c.JSON(http.StatusOK, map[string]any{"connected_bots": connected, "busy": group.busy, "bots": rows, "audio_scene_start_unix_ms": group.audioStart.UnixMilli(), "audio_scene_identities": sceneIdentities, "udp_read_buffers": buffers, "single_peer_connection_requested": group.singlePC, "join_concurrency": group.joinConcurrency, "go_runtime": rtcBotRuntimeStats(), "process_id": os.Getpid(), "process_cpu_seconds": rtcBotProcessCPU(), "process_mode": os.Getenv("LIVEKIT_BROWSER_BOT_PROCESS")})
	})
	router.POST("/__rtc-test/bots/stop", func(c echo.Context) error {
		group.mu.Lock()
		if group.busy {
			group.mu.Unlock()
			return c.NoContent(http.StatusConflict)
		}
		group.busy = true
		group.mu.Unlock()
		group.stop()
		group.mu.Lock()
		group.busy = false
		group.mu.Unlock()
		return c.NoContent(http.StatusNoContent)
	})
	router.POST("/__rtc-test/bots/start", func(c echo.Context) error {
		var cmd struct {
			SessionID string `json:"session_id"`
			Members   int    `json:"members"`
			Quality   string `json:"quality"`
		}
		if err := c.Bind(&cmd); err != nil || cmd.Members < 2 || cmd.Members > len(f.cookies) || cmd.Members > 100 || video[cmd.Quality] == nil {
			return c.NoContent(http.StatusBadRequest)
		}
		if _, err := uuid.Parse(cmd.SessionID); err != nil {
			return c.NoContent(http.StatusBadRequest)
		}
		group.mu.Lock()
		if group.busy || len(group.rooms) != 0 {
			group.mu.Unlock()
			return c.NoContent(http.StatusConflict)
		}
		dimensions := map[string][2]uint32{"360p": {640, 360}, "720p": {1280, 720}, "1080p": {1920, 1080}}[cmd.Quality]
		group.videoWidth, group.videoHeight = dimensions[0], dimensions[1]
		group.busy = true
		group.counters = make([]*rtcBotCounters, cmd.Members-1)
		group.identities = sync.Map{}
		group.audioStart = time.Now()
		ctx, cancel := context.WithCancel(f.ctx)
		group.cancel = cancel
		group.mu.Unlock()
		defer func() { group.mu.Lock(); group.busy = false; group.mu.Unlock() }()
		dut, err := f.dutIdentity(ctx, cmd.SessionID)
		if err != nil {
			return c.String(http.StatusConflict, "DUT is not joined")
		}
		group.identities.Store(dut, 0)
		if err := rtcBotJoinAll(ctx, cancel, cmd.Members-1, group.joinConcurrency, func(index int) error {
			return group.add(ctx, f, cmd.SessionID, index, cmd.Members, video[cmd.Quality], audio)
		}); err != nil {
			group.stop()
			return c.String(http.StatusBadGateway, err.Error())
		}
		return c.JSON(http.StatusOK, map[string]any{"members": cmd.Members, "bots": cmd.Members - 1, "quality": cmd.Quality, "join_concurrency": group.joinConcurrency, "audio_profile": os.Getenv("LIVEKIT_BROWSER_BOT_AUDIO_PROFILE"), "codec_profile": os.Getenv("LIVEKIT_BROWSER_BOT_CODEC_PROFILE"), "audio_subscriptions": os.Getenv("LIVEKIT_BROWSER_BOT_AUDIO_SUBSCRIPTIONS"), "audio_scene": os.Getenv("LIVEKIT_BROWSER_BOT_AUDIO_SCENE"), "profile": "single-layer-h264-30fps-ring-k4;product-DUT;opus-25pct-tone"})
	})
}

func (g *rtcBotGroup) add(ctx context.Context, f *rtcBotAPI, session string, index, total int, frames, audio [][]byte) error {
	joined, err := rtcBotRequest(ctx, f, index, "POST", "/sessions/"+session+"/join", map[string]any{})
	if err != nil {
		return err
	}
	snapshot := joined["snapshot"].(map[string]any)
	identity := snapshot["connection"].(map[string]any)["identity"].(string)
	g.identities.Store(identity, index)
	counter := &rtcBotCounters{}
	policy := &rtcBotAudioPolicy{active: os.Getenv("LIVEKIT_BROWSER_BOT_AUDIO_SUBSCRIPTIONS") == "active", errors: func() { counter.WriteErrors.Add(1) }, desiredCount: &counter.DesiredAudioSubscriptions}
	cb := &lksdk.RoomCallback{}
	cb.OnTrackPublished = func(pub *lksdk.RemoteTrackPublication, peer *lksdk.RemoteParticipant) {
		publisher, ok := g.identities.Load(peer.Identity())
		if !ok {
			return
		}
		distance := (publisher.(int) - index + total) % total
		policy.update()
		videoLimit := 4
		if len(g.thumbnail) > 0 {
			videoLimit = 8
			layout := os.Getenv("LIVEKIT_BROWSER_LAYOUT_REMOTE_VIDEOS")
			if layout == "9" || (layout == "auto" && total >= 18) {
				videoLimit = 9
			}
		}
		if pub.Source() == lk.TrackSource_CAMERA && distance > 0 && distance <= min(total-1, videoLimit) {
			if err := pub.SetSubscribed(true); err != nil {
				counter.WriteErrors.Add(1)
			}
		}
	}
	cb.OnActiveSpeakersChanged = func([]lksdk.Participant) { policy.update() }
	cb.OnTrackUnpublished = func(*lksdk.RemoteTrackPublication, *lksdk.RemoteParticipant) { policy.update() }
	cb.OnTrackMuted = func(lksdk.TrackPublication, lksdk.Participant) { policy.update() }
	cb.OnTrackUnmuted = cb.OnTrackMuted
	cb.OnParticipantDisconnected = func(*lksdk.RemoteParticipant) { policy.update() }
	cb.OnTrackSubscribed = func(track *webrtc.TrackRemote, pub *lksdk.RemoteTrackPublication, peer *lksdk.RemoteParticipant) {
		isVideo := pub.Source() == lk.TrackSource_CAMERA
		received, _ := counter.AudioByPublisher.LoadOrStore(peer.Identity(), &rtcBotAudioReception{})
		reception := received.(*rtcBotAudioReception)
		packets := &atomic.Int64{}
		if isVideo {
			counter.VideoSubscriptions.Add(1)
			counter.VideoPacketsByTrack.Store(pub.SID(), packets)
			quality := lk.VideoQuality_HIGH
			if len(g.thumbnail) > 0 {
				publisher, ok := g.identities.Load(peer.Identity())
				if ok && (publisher.(int)-index+total)%total != 1 {
					quality = lk.VideoQuality_LOW
				}
			}
			if err := pub.SetVideoQuality(quality); err != nil {
				counter.WriteErrors.Add(1)
			}
		} else {
			counter.AudioSubscriptions.Add(1)
		}
		go func() {
			// ReadRTP allocates a fresh MTU buffer and packet for every read.
			// Robots only count RTP: retain one buffer and packet per track.
			buffer := make([]byte, 1500)
			var packet rtp.Packet
			for {
				n, _, err := track.Read(buffer)
				if err != nil {
					return
				}
				payloadBytes := 0
				if g.fastCount {
					payloadBytes, err = rtcBotRTPPayloadSize(buffer[:n])
				} else {
					err = packet.Unmarshal(buffer[:n])
					payloadBytes = len(packet.Payload)
				}
				if err != nil {
					counter.WriteErrors.Add(1)
					continue
				}
				counter.ReceivedPackets.Add(1)
				counter.ReceivedBytes.Add(int64(payloadBytes))
				if isVideo {
					packets.Add(1)
					counter.ReceivedVideoPackets.Add(1)
				} else {
					counter.ReceivedAudioPackets.Add(1)
					reception.Packets.Add(1)
					reception.LastUnixMS.Store(time.Now().UnixMilli())
				}
			}
		}()
	}
	cb.OnTrackUnsubscribed = func(_ *webrtc.TrackRemote, pub *lksdk.RemoteTrackPublication, _ *lksdk.RemoteParticipant) {
		if pub.Source() == lk.TrackSource_CAMERA {
			counter.VideoSubscriptions.Add(-1)
			counter.VideoPacketsByTrack.Delete(pub.SID())
		} else {
			counter.AudioSubscriptions.Add(-1)
		}
	}
	codecOptions, err := rtcBotCodecOptions(os.Getenv("LIVEKIT_BROWSER_BOT_CODEC_PROFILE"))
	if err != nil {
		return err
	}
	connectOptions := []lksdk.ConnectOption{lksdk.WithAutoSubscribe(false), lksdk.WithConnectTimeout(12 * time.Second)}
	connectOptions = append(connectOptions, codecOptions...)
	if g.singlePC {
		connectOptions = append(connectOptions, lksdk.WithSinglePeerConnection())
	}
	if os.Getenv("LIVEKIT_BROWSER_BOT_PACING") == "paced" {
		// Preserve encoded frames and bitrate while spreading frame fragments
		// over time instead of writing an entire keyframe in one burst.
		connectOptions = append(connectOptions, lksdk.WithPacer(pacer.NewPacerFactory(
			pacer.LeakyBucketPacer, pacer.WithSendInterval(5*time.Millisecond),
			pacer.WithBitrate(rtcBotPacingBitrate(frames)), pacer.WithMaxLatency(50*time.Millisecond),
		)))
	}
	room, err := lksdk.ConnectToRoomWithToken(f.livekitURL, joined["token"].(string), cb, connectOptions...)
	if err != nil {
		return fmt.Errorf("bot %d/%d media connection: %w", index, total-1, err)
	}
	policy.mu.Lock()
	policy.room = room
	policy.mu.Unlock()
	policy.update()
	if g.readBufferBytes > 0 {
		buffers := rtcBotUDPReadBuffers(g.readBufferBytes)
		if !buffers.Supported || buffers.Sockets == 0 || buffers.Errors != 0 || buffers.MinBytes < g.readBufferBytes {
			room.Disconnect()
			return fmt.Errorf("robot UDP buffer request did not take effect: %+v", buffers)
		}
	}
	g.mu.Lock()
	g.rooms = append(g.rooms, room)
	g.counters[index-1] = counter
	g.mu.Unlock()
	deadline := time.Now().Add(20 * time.Second)
	ready := false
	for time.Now().Before(deadline) {
		view, err := rtcBotRequest(ctx, f, index, "GET", "/sessions/"+session, nil)
		if err != nil {
			return err
		}
		if connection, ok := view["connection"].(map[string]any); ok && connection["connection_phase"] == "connected" {
			ready = true
			break
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(100 * time.Millisecond):
		}
	}
	if !ready {
		return fmt.Errorf("bot %d activation timed out", index)
	}
	if os.Getenv("LIVEKIT_BROWSER_AUDIO_ONLY") != "true" && len(g.thumbnail) > 0 {
		if err := g.publishLayoutCamera(ctx, room, index, counter, frames); err != nil {
			return err
		}
	}
	audioStart := g.audioStart
	for _, source := range []lk.TrackSource{lk.TrackSource_CAMERA, lk.TrackSource_MICROPHONE} {
		if source == lk.TrackSource_CAMERA && (os.Getenv("LIVEKIT_BROWSER_AUDIO_ONLY") == "true" || len(g.thumbnail) > 0) {
			continue
		}
		interval, samples := time.Second/30, frames
		codec := webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeH264, ClockRate: 90000, SDPFmtpLine: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f"}
		if source == lk.TrackSource_MICROPHONE {
			interval, samples = 20*time.Millisecond, audio
			codec = webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus, ClockRate: 48000, Channels: 2}
		}
		track, err := lksdk.NewLocalTrack(codec)
		if err != nil {
			return err
		}
		writeSample := track.WriteSample
		var publishTrack webrtc.TrackLocal = track
		if _, err = room.LocalParticipant.PublishTrack(publishTrack, &lksdk.TrackPublicationOptions{Source: source}); err != nil {
			return err
		}
		g.writers.Add(1)
		go func(source lk.TrackSource, interval time.Duration, samples [][]byte) {
			defer g.writers.Done()
			ticker := time.NewTicker(interval)
			defer ticker.Stop()
			sampleStart := time.Now()
			clock := &rtcBotSampleClock{}
			reportedSampleError := false
			ordinal := index % len(samples)
			dtx := os.Getenv("LIVEKIT_BROWSER_BOT_AUDIO_PROFILE") == "dtx"
			// Video must start on the clip's first keyframe. Audio can be staggered.
			if source == lk.TrackSource_CAMERA {
				ordinal = 0
			}
			for {
				select {
				case <-ctx.Done():
					return
				case scheduled := <-ticker.C:
					delay := time.Since(scheduled).Microseconds()
					for previous := counter.MaxSendDelayUS.Load(); delay > previous; previous = counter.MaxSendDelayUS.Load() {
						if counter.MaxSendDelayUS.CompareAndSwap(previous, delay) {
							break
						}
					}
					data := samples[ordinal%len(samples)]
					var options *lksdk.SampleWriteOptions
					if source == lk.TrackSource_MICROPHONE {
						active := (index+ordinal/50)%4 == 0
						if os.Getenv("LIVEKIT_BROWSER_BOT_AUDIO_SCENE") == "rotating-four" {
							active = rtcBotRotatingSpeaker(index, total, int(time.Since(audioStart)/(20*time.Millisecond)))
						}
						switch os.Getenv("LIVEKIT_BROWSER_BOT_AUDIO_SCENE") {
						case "single":
							active = index == 1
						case "all":
							active = true
						}
						level := uint8(127)
						if active {
							level = 20
						} else if dtx && ordinal%20 != 0 {
							data = nil
						} else {
							data = []byte{0xf8, 0xff, 0xfe}
						}
						options = &lksdk.SampleWriteOptions{AudioLevel: &level}
					}
					sample, corrected := clock.sample(data, interval, scheduled.Sub(sampleStart), codec.ClockRate)
					if corrected {
						counter.TimestampCorrections.Add(1)
					}
					if err := writeSample(sample, options); err != nil {
						counter.WriteErrors.Add(1)
						// Bounded diagnostics: never emit network addresses or media.
						if reportedSampleError {
							continue
						}
						reportedSampleError = true
						if err.Error() == "out-of-order sample" || err.Error() == "invalid duration sample" {
							fmt.Fprintf(os.Stderr, "robot sample error bot=%d source=%s kind=%s elapsed_ns=%d\n", index, source, err.Error(), scheduled.Sub(sampleStart).Nanoseconds())
						} else {
							fmt.Fprintf(os.Stderr, "robot sample error bot=%d source=%s type=%T\n", index, source, err)
						}
					}
					if source == lk.TrackSource_CAMERA {
						counter.VideoFrames.Add(1)
						counter.VideoBytes.Add(int64(len(data)))
					} else {
						if len(data) > 0 {
							counter.AudioPackets.Add(1)
							counter.AudioBytes.Add(int64(len(data)))
						} else {
							counter.AudioSuppressed.Add(1)
						}
					}
					ordinal++
				}
			}
		}(source, interval, samples)
	}
	return nil
}
