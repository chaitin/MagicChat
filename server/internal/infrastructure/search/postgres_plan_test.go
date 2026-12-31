package search

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	searchapp "app/internal/application/search"
	"app/internal/store"

	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

type captureSearchSQL struct {
	logger.Interface
	query string
}

func (c *captureSearchSQL) Trace(_ context.Context, _ time.Time, fc func() (string, int64), _ error) {
	statement, _ := fc()
	if strings.HasPrefix(statement, "SELECT") {
		c.query = statement
	}
}

func TestPostgresSearchUsesIndependentTextIndexes(t *testing.T) {
	dsn := os.Getenv("POSTGRES_TEST_DSN")
	if dsn == "" {
		t.Skip("POSTGRES_TEST_DSN is not configured")
	}
	db, err := store.OpenPostgres(dsn)
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.Exec("CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public").Error; err != nil {
		t.Fatal(err)
	}
	// Temporary tables keep the execution-plan fixture on one isolated connection.
	err = db.Transaction(func(tx *gorm.DB) error {
		statements := []string{
			`SET LOCAL TIME ZONE 'UTC'`,
			`CREATE TEMP TABLE conversations (id uuid PRIMARY KEY, kind text, status text) ON COMMIT DROP`,
			`CREATE TEMP TABLE conversation_members (conversation_id uuid, member_type text, member_id uuid, left_at timestamptz, history_visible_from_seq bigint) ON COMMIT DROP`,
			`CREATE TEMP TABLE conversation_topics (conversation_id uuid, parent_conversation_id uuid, source_message_seq bigint) ON COMMIT DROP`,
			`CREATE TEMP TABLE conversation_topic_participants (conversation_id uuid, participant_type text, participant_id uuid, history_visible_from_seq bigint) ON COMMIT DROP`,
			`CREATE TEMP TABLE message_registry (id uuid PRIMARY KEY, conversation_id uuid, seq bigint, created_at timestamptz, partition_year smallint, sender_type text, sender_id uuid, summary text, deleted_at timestamptz, revoked_at timestamptz) ON COMMIT DROP`,
			`CREATE TEMP TABLE message_ui_search (message_id uuid PRIMARY KEY, search_text text) ON COMMIT DROP`,
			`INSERT INTO conversations VALUES ('11111111-1111-4111-8111-111111111111', 'group', 'active')`,
			`INSERT INTO conversation_members VALUES ('11111111-1111-4111-8111-111111111111', 'user', '22222222-2222-4222-8222-222222222222', NULL, 1)`,
			`INSERT INTO message_registry (id, conversation_id, seq, created_at, partition_year, sender_type, sender_id, summary)
			 SELECT md5(n::text)::uuid, '11111111-1111-4111-8111-111111111111', n,
			 '2026-07-28 12:00:00Z'::timestamptz + n * interval '1 microsecond', 2026, 'user',
			 '33333333-3333-4333-8333-333333333333', CASE WHEN n IN (1, 200000) THEN 'needlematch' ELSE 'ordinary history ' || n END
			 FROM generate_series(1,200000) n`,
			`INSERT INTO message_ui_search SELECT md5(n::text)::uuid, CASE WHEN n=200000 THEN 'needlematch' ELSE 'UI full content ' || n END FROM generate_series(100001,200000) n`,
			`CREATE INDEX search_test_summary_trgm ON message_registry USING gin (summary public.gin_trgm_ops)`,
			`CREATE INDEX search_test_ui_trgm ON message_ui_search USING gin (search_text public.gin_trgm_ops)`,
			`CREATE INDEX search_test_conversation_order ON message_registry (conversation_id, partition_year DESC, created_at DESC, id DESC) WHERE deleted_at IS NULL AND revoked_at IS NULL AND sender_type IN ('user','app')`,
			`CREATE INDEX search_test_sender_order ON message_registry (sender_id, partition_year DESC, created_at DESC, id DESC) WHERE deleted_at IS NULL AND revoked_at IS NULL AND sender_type IN ('user','app')`,
			`ANALYZE conversations`, `ANALYZE conversation_members`, `ANALYZE conversation_topics`,
			`ANALYZE conversation_topic_participants`, `ANALYZE message_registry`, `ANALYZE message_ui_search`,
		}
		for _, statement := range statements {
			if err := tx.Exec(statement).Error; err != nil {
				return err
			}
		}
		for _, sender := range []string{"", "33333333-3333-4333-8333-333333333333"} {
			for _, keyword := range []string{"missingneedle", "needlematch"} {
				capture := &captureSearchSQL{Interface: logger.Default.LogMode(logger.Silent)}
				backend := NewPostgresMessageBackend(tx.Session(&gorm.Session{Logger: capture}))
				page, err := backend.SearchCandidates(t.Context(), searchapp.CandidateQuery{
					AccountID: "22222222-2222-4222-8222-222222222222", SenderID: sender,
					Keyword: keyword, From: time.Date(2026, 7, 28, 11, 0, 0, 0, time.UTC),
					To: time.Date(2026, 7, 28, 13, 0, 0, 0, time.UTC), Limit: 20,
				})
				if err != nil {
					return err
				}
				want := 0
				if keyword == "needlematch" {
					want = 2
				}
				if len(page.Candidates) != want || want == 2 && (page.Candidates[0].Seq != 200000 || page.Candidates[1].Seq != 1) {
					return fmt.Errorf("sender=%q keyword=%q: candidates=%+v", sender, keyword, page.Candidates)
				}
				var plan string
				if err := tx.Raw("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + capture.query).Scan(&plan).Error; err != nil {
					return err
				}
				for _, index := range []string{"search_test_summary_trgm", "search_test_ui_trgm"} {
					if !strings.Contains(plan, `"Index Name": "`+index+`"`) {
						return fmt.Errorf("sender=%q keyword=%q did not use %s: %s", sender, keyword, index, plan)
					}
				}
				var parsed []struct {
					ExecutionTime float64 `json:"Execution Time"`
				}
				if err := json.Unmarshal([]byte(plan), &parsed); err != nil {
					return err
				}
				t.Logf("sender filter=%t keyword=%s: both trigram indexes used, execution %.3f ms", sender != "", keyword, parsed[0].ExecutionTime)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
