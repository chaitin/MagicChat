package oidcprovider

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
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

type capacitySQL struct {
	logger.Interface
	queries, nanos atomic.Int64
	profile        bool
	parts          [3]atomic.Int64
}

func (s *capacitySQL) Trace(_ context.Context, start time.Time, statement func() (string, int64), _ error) {
	elapsed := time.Since(start)
	s.queries.Add(1)
	s.nanos.Add(elapsed.Nanoseconds())
	if s.profile {
		query, _ := statement()
		index := 0
		if strings.Contains(query, "user_sessions") {
			index = 2
		} else if strings.Contains(query, "'parent'") {
			index = 1
		}
		s.parts[index].Add(elapsed.Nanoseconds())
	}
}

// Opt-in capacity probe. It exercises the managed provider over real HTTP and
// PostgreSQL with 10,000 independent device sessions and 30,000 relationships.
// A duration override is explicitly a short probe, not the ten-minute acceptance.
func TestIntegrationCapacity(t *testing.T) {
	if os.Getenv("OIDC_CAPACITY") != "1" {
		t.Skip("set OIDC_CAPACITY=1 with POSTGRES_TEST_DSN")
	}
	if os.Getenv("POSTGRES_TEST_DSN") == "" {
		t.Fatal("capacity testing requires PostgreSQL")
	}
	duration := 10 * time.Minute
	if raw := os.Getenv("OIDC_CAPACITY_DURATION"); raw != "" {
		var err error
		duration, err = time.ParseDuration(raw)
		if err != nil || duration < time.Second || duration > 10*time.Minute {
			t.Fatal("OIDC_CAPACITY_DURATION must be between 1s and 10m")
		}
	}
	f := integrationSetup(t)
	pool, _ := f.db.DB()
	pool.SetMaxOpenConns(40)
	pool.SetMaxIdleConns(40)
	// Three hot groups by default. The dispersed profile uses 100 groups.
	groupCount := 3
	if os.Getenv("OIDC_CAPACITY_GROUPS") == "dispersed" {
		groupCount = 100
	}
	groups := []string{f.group.ID}
	for i := 1; i < groupCount; i++ {
		id := uuid.NewString()
		groups = append(groups, id)
		if err := f.db.Create(&store.Conversation{ID: id, Name: "Capacity group", Kind: store.ConversationKindGroup, Status: store.ConversationStatusActive, PostingPolicy: store.ConversationPostingPolicyOpen, CreatedByUserID: f.user.ID, Visibility: store.ConversationVisibilityPrivate}).Error; err != nil {
			t.Fatal(err)
		}
	}
	for _, group := range groups {
		for _, member := range []store.ConversationMember{
			{ConversationID: group, MemberType: store.ConversationMemberTypeUser, MemberID: f.user.ID, Role: "member"},
			{ConversationID: group, MemberType: store.ConversationMemberTypeUser, MemberID: f.other.ID, Role: "member"},
		} {
			if err := f.db.Where("conversation_id = ? AND member_type = ? AND member_id = ?", member.ConversationID, member.MemberType, member.MemberID).FirstOrCreate(&member).Error; err != nil {
				t.Fatal(err)
			}
		}
	}
	now := time.Now().UTC()
	checks := make([]sessionCheck, 10000)
	relations := make([]relationshipCheck, 0, 30000)
	parents := make([]store.UserSession, 0, 10000)
	registrations := make([]store.OIDCRecord, 0, 10000)
	for i := range checks {
		subject := f.user.ID
		if i%2 == 1 {
			subject = f.other.ID
		}
		id := uuid.NewString()
		sid := f.s.SID("magicdoc", id)
		checks[i] = sessionCheck{subject, sid}
		for j := 0; j < 3; j++ {
			relations = append(relations, relationshipCheck{Subject: subject, SID: sid, GroupID: groups[(i*3+j)%len(groups)]})
		}
		if i == 9 {
			continue
		} // A denied session is mixed into the real workload.
		expiry := now.Add(2 * time.Hour)
		parents = append(parents, store.UserSession{ID: id, UserID: subject, TokenHash: auth.HashSessionToken(id), CreatedAt: now, LastSeenAt: now, ExpiresAt: expiry})
		registrations = append(registrations, store.OIDCRecord{Kind: "parent", Key: auth.HashSessionToken(sid), ClientID: "magicdoc", ParentID: id, Subject: subject, Active: true, ExpiresAt: expiry, Payload: "{}"})
	}
	if err := f.db.CreateInBatches(parents, 250).Error; err != nil {
		t.Fatal(err)
	}
	if err := f.db.CreateInBatches(registrations, 250).Error; err != nil {
		t.Fatal(err)
	}
	if os.Getenv("OIDC_CAPACITY_PROFILE") == "1" {
		logCapacityRegistrationPlan(t, f.db, checks[:100])
	}
	encoded, _ := json.Marshal(f.s.Config)
	if err := f.db.Model(&store.OIDCSettings{}).Where("id = ?", 1).Updates(map[string]any{"enabled": true, "payload": string(encoded)}).Error; err != nil {
		t.Fatal(err)
	}
	manager := NewManager(f.db, f.s.Config.Issuer)
	meters := []*capacitySQL{{Interface: logger.Default, profile: os.Getenv("OIDC_CAPACITY_PROFILE") == "1"}, {Interface: logger.Default, profile: os.Getenv("OIDC_CAPACITY_PROFILE") == "1"}}
	paths := []string{"/integrations/v1/sessions/check", "/integrations/v1/memberships/check"}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		index := 0
		if r.URL.Path == paths[1] {
			index = 1
		}
		rec := httptest.NewRecorder()
		err := manager.WithProvider(r.Context(), func(s *Service, c context.Context) error {
			tx := s.Storage.db(c).Session(&gorm.Session{Logger: meters[index]})
			r = r.WithContext(context.WithValue(c, transactionKey{}, tx))
			if index == 0 {
				s.SessionsCheck(rec, r)
			} else {
				s.MembershipsCheck(rec, r)
			}
			return nil
		})
		if err != nil {
			http.Error(w, "provider unavailable", 503)
			return
		}
		for k, v := range rec.Header() {
			w.Header()[k] = v
		}
		w.WriteHeader(rec.Code)
		_, _ = w.Write(rec.Body.Bytes())
	}))
	defer server.Close()
	type batch struct {
		body     []byte
		expected map[string]bool
	}
	all := make([][]batch, 2)
	for i := 0; i < len(checks); i += 100 {
		body, _ := json.Marshal(map[string]any{"sessions": checks[i : i+100]})
		expected := map[string]bool{}
		for _, item := range checks[i : i+100] {
			expected[item.SID] = item.SID != checks[9].SID
		}
		all[0] = append(all[0], batch{body, expected})
	}
	for i := 0; i < len(relations); i += 100 {
		body, _ := json.Marshal(map[string]any{"checks": relations[i : i+100]})
		expected := map[string]bool{}
		for _, item := range relations[i : i+100] {
			expected[item.SID+"/"+item.GroupID] = item.SID != checks[9].SID
		}
		all[1] = append(all[1], batch{body, expected})
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.MaxIdleConnsPerHost = 200
	transport.MaxIdleConns = 200
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, Timeout: 2 * time.Second}
	type sample struct {
		elapsed time.Duration
		bad     bool
		unsafe  bool
	}
	var token atomic.Value
	token.Store(f.machineToken)
	renew := func() {
		token.Store(tokens(t, f.post(t, "/oidc/token", url.Values{"grant_type": {"client_credentials"}, "scope": {strings.Join(f.s.Config.Clients[0].ServiceScopes, " ")}}))["access_token"].(string))
	}
	var mu sync.Mutex
	var wg sync.WaitGroup
	stats := make([][]sample, 2)
	positions := [2]int{}
	submit := func(index int) {
		b := all[index][positions[index]%len(all[index])]
		positions[index]++
		wg.Add(1)
		go func() {
			defer wg.Done()
			start := time.Now()
			r, _ := http.NewRequest("POST", server.URL+paths[index], bytes.NewReader(b.body))
			r.Header.Set("Authorization", "Bearer "+token.Load().(string))
			r.Header.Set("Content-Type", "application/json")
			res, err := client.Do(r)
			value := sample{bad: true}
			if err == nil {
				body, readErr := io.ReadAll(res.Body)
				res.Body.Close()
				// Use explicit tags for the four session flags.
				var raw struct {
					Sessions []struct {
						SID      string `json:"sid"`
						Active   bool   `json:"active"`
						Account  bool   `json:"account_active"`
						Parent   bool   `json:"parent_active"`
						Approved bool   `json:"client_approved"`
					}
					Items []struct {
						SID    string `json:"sid"`
						Group  string `json:"group_id"`
						Member bool   `json:"member"`
					}
				}
				value.bad = readErr != nil || res.StatusCode != 200 || json.Unmarshal(body, &raw) != nil
				if !value.bad {
					count := len(raw.Sessions)
					if index == 1 {
						count = len(raw.Items)
					}
					value.bad = count != 100
					seen := map[string]bool{}
					if index == 0 {
						for _, item := range raw.Sessions {
							want, known := b.expected[item.SID]
							allowed := item.Active && item.Account && item.Parent && item.Approved
							value.unsafe = value.unsafe || (allowed && !want)
							value.bad = value.bad || !known || seen[item.SID] || allowed != want
							seen[item.SID] = true
						}
					} else {
						for _, item := range raw.Items {
							key := item.SID + "/" + item.Group
							want, known := b.expected[key]
							value.unsafe = value.unsafe || (item.Member && !want)
							value.bad = value.bad || !known || seen[key] || item.Member != want
							seen[key] = true
						}
					}
				}
			}
			value.elapsed = time.Since(start)
			mu.Lock()
			stats[index] = append(stats[index], value)
			mu.Unlock()
		}()
	}
	report := func(label string) {
		for i, values := range stats {
			if len(values) == 0 {
				continue
			}
			durations := make([]time.Duration, 0, len(values))
			bad, unsafe := 0, 0
			for _, v := range values {
				durations = append(durations, v.elapsed)
				if v.bad {
					bad++
				}
				if v.unsafe {
					unsafe++
				}
			}
			slices.Sort(durations)
			p95, p99 := durations[(len(durations)*95+99)/100-1], durations[(len(durations)*99+99)/100-1]
			t.Logf("%s %s requests=%d error=%d wrong_allow=%d p95=%s p99=%s SQL=%d SQL_time=%s", label, paths[i], len(values), bad, unsafe, p95, p99, meters[i].queries.Load(), time.Duration(meters[i].nanos.Load()))
			if meters[i].profile {
				t.Logf("SQL profile auth=%s registrations=%s roots=%s", time.Duration(meters[i].parts[0].Load()), time.Duration(meters[i].parts[1].Load()), time.Duration(meters[i].parts[2].Load()))
			}
			if bad > 0 || unsafe > 0 {
				t.Errorf("%s returned invalid results", label)
			}
			if label != "burst" && os.Getenv("OIDC_CAPACITY_ASSERT_SLO") == "1" && (p95 > 200*time.Millisecond || p99 > 500*time.Millisecond) {
				t.Errorf("%s latency budget exceeded", label)
			}
		}
	}
	plans := []struct {
		name  string
		rates [2]int
	}{{"sessions-20", [2]int{20, 0}}, {"sessions-75", [2]int{75, 0}}, {"memberships-20", [2]int{0, 20}}, {"memberships-75", [2]int{0, 75}}, {"mixed", [2]int{25, 75}}}
	for _, plan := range plans {
		if chosen := os.Getenv("OIDC_CAPACITY_PHASE"); chosen != "" && chosen != plan.name {
			continue
		}
		renew()
		stats = make([][]sample, 2)
		for _, m := range meters {
			m.queries.Store(0)
			m.nanos.Store(0)
			for i := range m.parts {
				m.parts[i].Store(0)
			}
		}
		before := pool.Stats()
		start := time.Now()
		nextRenew := start.Add(4 * time.Minute)
		// One-millisecond scheduling makes the two rates independent and avoids
		// delaying a first request to fill a batch. All bodies already contain 100 items.
		tick := time.NewTicker(time.Millisecond)
		sent := [2]int{}
		for at := range tick.C {
			elapsed := at.Sub(start)
			if elapsed >= duration {
				break
			}
			if at.After(nextRenew) {
				renew()
				nextRenew = at.Add(4 * time.Minute)
			}
			for index, rate := range plan.rates {
				if rate == 0 {
					continue
				}
				desired := 1 + int(elapsed.Seconds()*float64(rate))
				for sent[index] < desired {
					submit(index)
					sent[index]++
				}
			}
		}
		tick.Stop()
		wg.Wait()
		report(plan.name)
		after := pool.Stats()
		t.Logf("%s duration=%s sessions=10000 relationships=30000 groups=%d pool_waits=%d pool_wait=%s", plan.name, time.Since(start), groupCount, after.WaitCount-before.WaitCount, after.WaitDuration-before.WaitDuration)
	}
	for index := range paths {
		time.Sleep(time.Second)
		stats = make([][]sample, 2)
		for _, m := range meters {
			m.queries.Store(0)
			m.nanos.Store(0)
			for i := range m.parts {
				m.parts[i].Store(0)
			}
		}
		positions[index] = 0
		start := time.Now()
		for i := 0; i < 100; i++ {
			submit(index)
		}
		wg.Wait()
		report("burst")
		t.Logf("burst %s completed=%s deadline_missed=%t", paths[index], time.Since(start), time.Since(start) > time.Second)
		if os.Getenv("OIDC_CAPACITY_ASSERT_SLO") == "1" && time.Since(start) > time.Second {
			t.Errorf("%s burst exceeded 1 second", paths[index])
		}
	}
	t.Log(fmt.Sprintf("capacity probe complete: duration per phase %s; two accounts, distinct device sessions", duration))
}

func logCapacityRegistrationPlan(t *testing.T, db *gorm.DB, checks []sessionCheck) {
	keys := make([]string, 0, len(checks))
	for _, c := range checks {
		keys = append(keys, auth.HashSessionToken(c.SID))
	}
	var raw string
	statement := parentRegistrationQuery(db.Session(&gorm.Session{DryRun: true}), "magicdoc", keys).Find(&[]store.OIDCRecord{}).Statement
	pool, _ := db.DB()
	rows, err := pool.Query("EXPLAIN (ANALYZE,FORMAT JSON) "+statement.SQL.String(), statement.Vars...)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	if !rows.Next() {
		t.Fatal("empty query plan")
	}
	if err := rows.Scan(&raw); err != nil {
		t.Fatal(err)
	}
	var plan []map[string]any
	if json.Unmarshal([]byte(raw), &plan) != nil {
		t.Fatal("invalid query plan")
	}
	var clean func(map[string]any) map[string]any
	clean = func(node map[string]any) map[string]any {
		out := map[string]any{}
		for _, key := range []string{"Node Type", "Relation Name", "Index Name", "Actual Total Time", "Actual Rows", "Plan Rows", "Rows Removed by Filter"} {
			if value, ok := node[key]; ok {
				out[key] = value
			}
		}
		if children, ok := node["Plans"].([]any); ok {
			for _, child := range children {
				out[fmt.Sprintf("child-%d", len(out))] = clean(child.(map[string]any))
			}
		}
		return out
	}
	safe, _ := json.Marshal(clean(plan[0]["Plan"].(map[string]any)))
	t.Logf("registration lookup plan (no parameters): %s", safe)
}
