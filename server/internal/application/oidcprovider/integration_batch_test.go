package oidcprovider

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"app/internal/auth"
	"app/internal/store"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

type sqlCount struct {
	logger.Interface
	count atomic.Int64
}

func (c *sqlCount) Trace(_ context.Context, _ time.Time, _ func() (string, int64), _ error) {
	c.count.Add(1)
}

func TestIntegrationBatchQueryCount(t *testing.T) {
	f := integrationSetup(t)
	now := time.Now().UTC()
	// Real distinct sessions, two different accounts, with one denied session
	// mixed into the batch. Populate the same root registration as OIDC logout.
	if err := f.db.Create(&store.ConversationMember{ConversationID: f.group.ID, MemberType: store.ConversationMemberTypeUser, MemberID: f.other.ID, Role: "member"}).Error; err != nil {
		t.Fatal(err)
	}
	sessions := make([]sessionCheck, 0, 101)
	relations := make([]relationshipCheck, 0, 101)
	parents := make([]store.UserSession, 0, 100)
	registrations := make([]store.OIDCRecord, 0, 100)
	for i := 0; i < 101; i++ {
		subject := f.user.ID
		if i%2 == 1 {
			subject = f.other.ID
		}
		parent := uuid.NewString()
		sid := f.s.SID("magicdoc", parent)
		sessions = append(sessions, sessionCheck{subject, sid})
		relations = append(relations, relationshipCheck{Subject: subject, SID: sid, GroupID: f.group.ID})
		if i == 9 || i == 100 {
			continue
		}
		expiry := now.Add(time.Hour)
		parents = append(parents, store.UserSession{ID: parent, UserID: subject, TokenHash: auth.HashSessionToken(parent), CreatedAt: now, LastSeenAt: now, ExpiresAt: expiry})
		registrations = append(registrations, store.OIDCRecord{Kind: "parent", Key: auth.HashSessionToken(sid), ClientID: "magicdoc", ParentID: parent, Subject: subject, Active: true, ExpiresAt: expiry, Payload: "{}"})
	}
	if err := f.db.Create(&parents).Error; err != nil {
		t.Fatal(err)
	}
	if err := f.db.Create(&registrations).Error; err != nil {
		t.Fatal(err)
	}
	count := &sqlCount{Interface: logger.Default}
	db := f.db.Session(&gorm.Session{Logger: count})
	f.s.Storage.DB = db
	for _, tc := range []struct {
		name, request, response, active string
		handler                         http.HandlerFunc
		maxSQL                          int64
	}{
		{"sessions", "sessions", "sessions", "active", f.s.SessionsCheck, 3},
		{"memberships", "checks", "items", "member", f.s.MembershipsCheck, 4},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for _, n := range []int{0, 1, 10, 100, 101} {
				var values any = sessions[:n]
				if tc.name == "memberships" {
					values = relations[:n]
				}
				data, _ := json.Marshal(map[string]any{tc.request: values})
				count.count.Store(0)
				res := integrationRequest(tc.handler, http.MethodPost, "/batch", f.machineToken, string(data))
				if n == 0 || n == 101 {
					checkResponse(t, res, 400)
					continue
				}
				parsed := checkResponse(t, res, 200)[tc.response].([]any)
				if len(parsed) != n {
					t.Fatalf("got %d entries; want %d", len(parsed), n)
				}
				for i, row := range parsed {
					item := row.(map[string]any)
					if item["sid"] != sessions[i].SID || item[tc.active] != (i != 9) {
						t.Fatalf("item %d incorrect: %#v", i, item)
					}
				}
				queries := count.count.Load()
				if queries > tc.maxSQL {
					t.Fatalf("%d elements made %d SQL statements", n, queries)
				}
				t.Logf("batch=%d SQL=%d; response=%d bytes", n, queries, res.Body.Len())
			}
		})
	}
	if os.Getenv("OIDC_BATCH_SMOKE") == "1" && f.db.Dialector.Name() == "postgres" {
		runBatchLoadSmoke(t, f, sessions[:100], relations[:100])
	}
	// Ensure invalid alternatives can't borrow an approved session.
	input, _ := json.Marshal(map[string]any{"sessions": []sessionCheck{{f.other.ID, sessions[0].SID}}})
	r := integrationRequest(f.s.SessionsCheck, "POST", "/batch", f.machineToken, string(input))
	if !strings.Contains(r.Body.String(), "\"active\":false") {
		t.Fatal("mismatched account allowed")
	}
}

// A short loopback probe with a repeatable 100-session corpus. It includes the
// managed provider, HTTP client and PostgreSQL pool, but is not a production SLO test.
func runBatchLoadSmoke(t *testing.T, f *integrationFixture, sessions []sessionCheck, relations []relationshipCheck) {
	t.Helper()
	db := f.db
	pool, _ := db.DB()
	pool.SetMaxOpenConns(40)
	pool.SetMaxIdleConns(20)
	payload, _ := json.Marshal(f.s.Config)
	if err := db.Model(&store.OIDCSettings{}).Where("id = ?", 1).Updates(map[string]any{"enabled": true, "payload": string(payload)}).Error; err != nil {
		t.Fatal(err)
	}
	manager := NewManager(db, f.s.Config.Issuer)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rec := httptest.NewRecorder()
		err := manager.WithProvider(r.Context(), func(s *Service, c context.Context) error {
			r = r.WithContext(c)
			if r.URL.Path == "/sessions" {
				s.SessionsCheck(rec, r)
			} else {
				s.MembershipsCheck(rec, r)
			}
			return nil
		})
		if err != nil {
			http.Error(w, "provider error", 500)
			return
		}
		w.WriteHeader(rec.Code)
		_, _ = w.Write(rec.Body.Bytes())
	}))
	defer srv.Close()
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.MaxIdleConnsPerHost = 40
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, Timeout: 2 * time.Second}
	s, _ := json.Marshal(map[string]any{"sessions": sessions})
	m, _ := json.Marshal(map[string]any{"checks": relations})
	type sample struct {
		latency time.Duration
		ok      bool
	}
	var sessionsStats, memberStats []sample
	var mu sync.Mutex
	var wg sync.WaitGroup
	submit := func(path string, body []byte) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			start := time.Now()
			r, _ := http.NewRequest("POST", srv.URL+path, bytes.NewReader(body))
			r.Header.Set("Authorization", "Bearer "+f.machineToken)
			res, err := client.Do(r)
			ok := false
			if err == nil {
				output, readErr := io.ReadAll(res.Body)
				res.Body.Close()
				ok = readErr == nil && res.StatusCode == 200
				// The ninth zero-based entry lacks a registered session.
				if ok {
					var response struct {
						Sessions []struct{ Active bool }
						Items    []struct{ Member bool }
					}
					ok = json.Unmarshal(output, &response) == nil
					if path == "/sessions" {
						ok = ok && len(response.Sessions) == 100
						for i, v := range response.Sessions {
							ok = ok && v.Active == (i != 9)
						}
					}
					if path == "/memberships" {
						ok = ok && len(response.Items) == 100
						for i, v := range response.Items {
							ok = ok && v.Member == (i != 9)
						}
					}
				}
			}
			result := sample{time.Since(start), ok}
			mu.Lock()
			defer mu.Unlock()
			if path == "/sessions" {
				sessionsStats = append(sessionsStats, result)
			} else {
				memberStats = append(memberStats, result)
			}
		}()
	}
	report := func(name string, v []sample) {
		bad := 0
		durations := make([]time.Duration, 0, len(v))
		for _, s := range v {
			if !s.ok {
				bad++
			}
			durations = append(durations, s.latency)
		}
		slices.Sort(durations)
		if len(v) == 0 {
			t.Fatal("empty smoke result")
		}
		t.Logf("%s requests=%d errors=%d p95=%s p99=%s max=%s", name, len(v), bad, durations[(95*len(v)+99)/100-1], durations[(99*len(v)+99)/100-1], durations[len(v)-1])
		if bad > 0 {
			t.Errorf("%s: invalid responses", name)
		}
	}
	before := pool.Stats()
	tick := time.NewTicker(10 * time.Millisecond)
	for i := 0; i < 1000; i++ {
		<-tick.C
		if i%4 == 0 {
			submit("/sessions", s)
		} else {
			submit("/memberships", m)
		}
	}
	tick.Stop()
	wg.Wait()
	report("mixed sessions at 25 batches/s", sessionsStats)
	report("mixed memberships at 75 batches/s", memberStats)
	sessionsStats, memberStats = nil, nil
	time.Sleep(time.Second)
	for _, probe := range []struct {
		path string
		body []byte
	}{{"/sessions", s}, {"/memberships", m}} {
		begin := time.Now()
		for i := 0; i < 100; i++ {
			submit(probe.path, probe.body)
		}
		wg.Wait()
		t.Logf("%s 100-request burst completed in %s", probe.path, time.Since(begin))
	}
	report("burst sessions", sessionsStats)
	report("burst memberships", memberStats)
	after := pool.Stats()
	t.Logf("pool max=%d wait_count=%d total_wait=%s", after.MaxOpenConnections, after.WaitCount-before.WaitCount, after.WaitDuration-before.WaitDuration)
}
