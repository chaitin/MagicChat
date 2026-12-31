package httpserver

import (
	"strings"
	"testing"
	"time"
)

func TestRTCSoakMediaHealth(t *testing.T) {
	now := time.Now()
	for _, tc := range []struct {
		name, mode, want string
		change           func(audio, video [][]rtcSourceCounter)
	}{
		{name: "audio all peers", mode: "audio"},
		{name: "video four visible peers", mode: "video"},
		{name: "missing microphone", mode: "audio", want: "source=microphone receiver=0 publisher=1 packets=0", change: func(a, v [][]rtcSourceCounter) { a[0][1].packets.Store(0) }},
		{name: "stalled microphone", mode: "audio", want: "source=microphone receiver=1 publisher=2", change: func(a, v [][]rtcSourceCounter) { a[1][2].last.Store(now.Add(-6 * time.Second).UnixNano()) }},
		{name: "five second boundary", mode: "audio", change: func(a, v [][]rtcSourceCounter) { a[0][1].last.Store(now.Add(-5 * time.Second).UnixNano()) }},
		{name: "past five second boundary", mode: "audio", want: "source=microphone receiver=0 publisher=1", change: func(a, v [][]rtcSourceCounter) {
			a[0][1].last.Store(now.Add(-5*time.Second - time.Nanosecond).UnixNano())
		}},
		{name: "missing visible camera", mode: "video", want: "source=camera receiver=0 publisher=4", change: func(a, v [][]rtcSourceCounter) { v[0][4].packets.Store(0) }},
		{name: "stalled wrapped camera", mode: "video", want: "source=camera receiver=5 publisher=0", change: func(a, v [][]rtcSourceCounter) { v[5][0].last.Store(now.Add(-6 * time.Second).UnixNano()) }},
		{name: "self video", mode: "video", want: "unexpected video: receiver=0 publisher=0", change: func(a, v [][]rtcSourceCounter) { v[0][0].packets.Store(1) }},
		{name: "off page video", mode: "video", want: "unexpected video: receiver=0 publisher=5", change: func(a, v [][]rtcSourceCounter) { v[0][5].packets.Store(1) }},
		{name: "audio meeting video", mode: "audio", want: "unexpected video: receiver=0 publisher=1", change: func(a, v [][]rtcSourceCounter) { v[0][1].packets.Store(1) }},
		{name: "hidden video before media readiness", mode: "video", want: "unexpected video: receiver=0 publisher=5", change: func(a, v [][]rtcSourceCounter) {
			a[0][1].packets.Store(0)
			v[0][5].packets.Store(1)
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			const total = 6
			audio, video := make([][]rtcSourceCounter, total), make([][]rtcSourceCounter, total)
			for receiver := range audio {
				audio[receiver], video[receiver] = make([]rtcSourceCounter, total), make([]rtcSourceCounter, total)
				for publisher := range audio[receiver] {
					if receiver == publisher {
						continue
					}
					audio[receiver][publisher].packets.Store(5)
					audio[receiver][publisher].last.Store(now.UnixNano())
					if tc.mode == "video" && (publisher-receiver+total)%total <= 4 {
						video[receiver][publisher].packets.Store(5)
						video[receiver][publisher].last.Store(now.UnixNano())
					}
				}
			}
			if tc.change != nil {
				tc.change(audio, video)
			}
			err := rtcSoakMediaHealth(tc.mode, audio, video, now)
			if tc.want == "" {
				if err != nil {
					t.Fatal(err)
				}
			} else if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("error = %v, want %q", err, tc.want)
			}
		})
	}
}
