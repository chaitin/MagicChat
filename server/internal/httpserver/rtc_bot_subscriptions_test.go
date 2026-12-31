package httpserver

import (
	"fmt"
	"reflect"
	"sort"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	lk "github.com/livekit/protocol/livekit"
	lksdk "github.com/livekit/server-sdk-go/v2"
)

// Match the product microphone policy. SFU speaker metadata includes sources
// whose RTP is not subscribed. Keep previous microphones during silent gaps.
func rtcBotSelectAudio(candidates, speakers, previous []string) []string {
	eligible := make(map[string]bool, len(candidates))
	for _, id := range candidates {
		eligible[id] = true
	}
	limit := len(candidates)
	if limit > 16 {
		limit = 16
	}
	selected := make([]string, 0, limit)
	speaking := make(map[string]bool, len(speakers))
	for _, id := range speakers {
		speaking[id] = true
	}
	var incumbents []string
	for _, id := range previous {
		if speaking[id] {
			incumbents = append(incumbents, id)
		}
	}
	for _, group := range [][]string{incumbents, speakers, previous, candidates} {
		for _, id := range group {
			if len(selected) == limit {
				return selected
			}
			if eligible[id] {
				selected = append(selected, id)
				delete(eligible, id)
			}
		}
	}
	return selected
}

type rtcBotAudioPolicy struct {
	desiredCount   *atomic.Int64
	mu             sync.Mutex
	room           *lksdk.Room
	active         bool
	previous       []string
	lastTransition time.Time
	desired        map[string]bool
	errors         func()
}

func (p *rtcBotAudioPolicy) update() {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.room == nil {
		return
	}
	peers := p.room.GetRemoteParticipants()
	sort.Slice(peers, func(i, j int) bool { return peers[i].Identity() < peers[j].Identity() })
	var candidates, speakers []string
	for _, peer := range peers {
		for _, pub := range peer.TrackPublications() {
			if pub.Source() == lk.TrackSource_MICROPHONE && !pub.IsMuted() {
				candidates = append(candidates, peer.Identity())
				break
			}
		}
	}
	for _, speaker := range p.room.ActiveSpeakers() {
		speakers = append(speakers, speaker.Identity())
	}
	selected := candidates
	if p.active {
		now := time.Now()
		eligible, speaking, previous := map[string]bool{}, map[string]bool{}, map[string]bool{}
		for _, id := range candidates {
			eligible[id] = true
		}
		for _, id := range speakers {
			if eligible[id] {
				speaking[id] = true
			}
		}
		valid := len(p.previous) == min(16, len(candidates))
		for _, id := range p.previous {
			previous[id] = true
			valid = valid && eligible[id]
		}
		settling := false
		for _, peer := range peers {
			if !previous[peer.Identity()] {
				continue
			}
			for _, pub := range peer.TrackPublications() {
				if p.desired[pub.SID()] && !pub.IsSubscribed() {
					settling = true
				}
			}
		}
		age := now.Sub(p.lastTransition)
		overloaded := len(speaking) > 16
		selected = rtcBotSelectAudio(candidates, speakers, p.previous)
		if overloaded && valid {
			if age < 400*time.Millisecond || (settling && age < 1500*time.Millisecond) {
				selected = p.previous
			} else {
				stable := make([]string, 0, 16)
				seen := map[string]bool{}
				for _, id := range p.previous {
					if speaking[id] {
						stable = append(stable, id)
						seen[id] = true
					}
				}
				additions := 0
				for _, id := range selected {
					if !previous[id] && additions < 2 && len(stable) < 16 {
						stable = append(stable, id)
						seen[id] = true
						additions++
					}
				}
				for _, id := range p.previous {
					if !seen[id] && len(stable) < 16 {
						stable = append(stable, id)
						seen[id] = true
					}
				}
				selected = stable
			}
		}
		changed := len(selected) != len(p.previous)
		for _, id := range selected {
			changed = changed || !previous[id]
		}
		if changed {
			p.lastTransition = now
		}
	}
	p.previous = selected
	selectedSet := map[string]bool{}
	for _, id := range selected {
		selectedSet[id] = true
	}
	if p.desired == nil {
		p.desired = map[string]bool{}
	}
	live := map[string]bool{}
	type change struct {
		pub  *lksdk.RemoteTrackPublication
		want bool
	}
	var changes []change
	for _, peer := range peers {
		microphone := false
		for _, track := range peer.TrackPublications() {
			if track.Kind() != lksdk.TrackKindAudio {
				continue
			}
			pub := track.(*lksdk.RemoteTrackPublication)
			live[pub.SID()] = true
			shared := pub.Source() == lk.TrackSource_SCREEN_SHARE_AUDIO
			want := !p.active || (!pub.IsMuted() && (shared || (selectedSet[peer.Identity()] && !microphone)))
			if want && !shared {
				microphone = true
			}
			if p.desired[pub.SID()] != want {
				changes = append(changes, change{pub, want})
			}
		}
	}
	for _, want := range []bool{false, true} {
		for _, change := range changes {
			if change.want != want {
				continue
			}
			if err := change.pub.SetSubscribed(want); err != nil {
				p.errors()
			} else {
				p.desired[change.pub.SID()] = want
			}
		}
	}
	for id := range p.desired {
		if !live[id] {
			delete(p.desired, id)
		}
	}
	count := int64(0)
	for _, want := range p.desired {
		if want {
			count++
		}
	}
	p.desiredCount.Store(count)
}

// Global clock: no more than four remote speakers, all robots get a turn.
// This is an explicit product workload, separate from the 25%-speaking stress case.
func rtcBotRotatingSpeaker(index, total, ordinal int) bool {
	count := total - 1
	first := (ordinal / 200 * 4) % count
	return (index-1-first+count)%count < min(4, count)
}

func TestRTCBotAudioPolicySelectsHiddenSpeakersAndRetainsSilence(t *testing.T) {
	candidates := make([]string, 99)
	for i := range candidates {
		candidates[i] = fmt.Sprint(i)
	}
	previous := rtcBotSelectAudio(candidates, nil, nil)
	next := rtcBotSelectAudio(candidates, []string{"98", "97", "local", "98"}, previous)
	if len(next) != 16 || next[0] != "98" || next[1] != "97" {
		t.Fatalf("hidden speakers lost: %v", next)
	}
	if !reflect.DeepEqual(next, rtcBotSelectAudio(candidates, nil, next)) {
		t.Fatal("silence churned selection")
	}
	small := rtcBotSelectAudio(candidates[:16], []string{"98"}, next)
	if len(small) != 16 {
		t.Fatalf("small room lost microphones: %v", small)
	}
}

func TestRTCBotRotatingSpeakersCoverEveryParticipant(t *testing.T) {
	for _, total := range []int{2, 9, 17, 75, 100} {
		seen := map[int]bool{}
		for ordinal := 0; ordinal < (total-1)*200; ordinal += 200 {
			active := 0
			for index := 1; index < total; index++ {
				if rtcBotRotatingSpeaker(index, total, ordinal) {
					active++
					seen[index] = true
				}
			}
			if active != min(4, total-1) {
				t.Fatalf("%d participants have %d speakers", total, active)
			}
		}
		if len(seen) != total-1 {
			t.Fatalf("%d participants: only %d got a turn", total, len(seen))
		}
	}
}

func TestRTCBotAudioPolicyIgnoresActiveSpeakerRankChanges(t *testing.T) {
	candidates := make([]string, 99)
	for i := range candidates {
		candidates[i] = fmt.Sprint(i)
	}
	speakers := append([]string(nil), candidates[:25]...)
	previous := rtcBotSelectAudio(candidates, speakers, nil)
	for i := 0; i < 100; i++ {
		speakers = append(speakers[1:], speakers[0])
		next := rtcBotSelectAudio(candidates, speakers, previous)
		if !reflect.DeepEqual(next, previous) {
			t.Fatalf("rank change churned subscriptions: %v", next)
		}
	}
	next := rtcBotSelectAudio(candidates, []string{"98", "0"}, previous)
	if next[0] != "0" || next[1] != "98" || len(next) != 16 {
		t.Fatalf("new speaker did not displace silence: %v", next)
	}
}
