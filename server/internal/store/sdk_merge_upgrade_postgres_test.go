package store

import (
	"github.com/google/uuid"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPostgresSDKMergeUpgrade(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("POSTGRES_TEST_DSN"))
	if dsn == "" {
		t.Skip("POSTGRES_TEST_DSN is not configured")
	}
	base, err := OpenPostgres(dsn)
	if err != nil {
		t.Fatal(err)
	}
	sqlBase, _ := base.DB()
	defer sqlBase.Close()
	for _, baseline := range []string{"empty", "main47", "main52", "branch49", "branch80"} {
		t.Run(baseline, func(t *testing.T) {
			schema := "sdk_merge_" + strings.ReplaceAll(uuid.NewString(), "-", "")
			if err := base.Exec("CREATE SCHEMA " + schema).Error; err != nil {
				t.Fatal(err)
			}
			defer base.Exec("DROP SCHEMA " + schema + " CASCADE")
			scoped, err := postgresDSNWithSearchPath(dsn, schema)
			if err != nil {
				t.Fatal(err)
			}
			db, err := OpenPostgres(scoped)
			if err != nil {
				t.Fatal(err)
			}
			sqlDB, _ := db.DB()
			defer sqlDB.Close()
			switch baseline {
			case "main47":
				if err := runPostgresTestMigrationsTo(db, 46); err != nil {
					t.Fatal(err)
				}
				raw, err := os.ReadFile("../../migrations/00081_add_conversation_events.sql")
				if err != nil {
					t.Fatal(err)
				}
				dir := t.TempDir()
				if err := os.WriteFile(filepath.Join(dir, "00047_add_conversation_events.sql"), raw, 0600); err != nil {
					t.Fatal(err)
				}
				if err := RunGooseMigrations(db, "postgres", dir); err != nil {
					t.Fatal(err)
				}
				if err := db.Exec(`CREATE TABLE conversation_events_sdk_fixture PARTITION OF conversation_events FOR VALUES FROM ('2026-01-01') TO ('2027-01-01')`).Error; err != nil {
					t.Fatal(err)
				}
				if err := db.Exec(`INSERT INTO conversation_events(conversation_id, seq, event_type, created_at) VALUES (?, 1, 'message.revoked', '2026-12-17')`, uuid.NewString()).Error; err != nil {
					t.Fatal(err)
				}
			case "main52":
				if err := runPostgresTestMigrationsTo(db, 46); err != nil {
					t.Fatal(err)
				}
				dir := t.TempDir()
				for from, to := range map[string]string{
					"00081_add_conversation_events.sql": "00047_add_conversation_events.sql",
					"00084_remove_friendships.sql":      "00048_remove_friendships.sql",
					"00085_generated_group_avatar.sql":  "00049_generated_group_avatar.sql",
					"00086_group_avatar_schedule.sql":   "00050_group_avatar_schedule.sql",
					"00087_stickers.sql":                "00051_stickers.sql",
					"00088_sticker_thumbnails.sql":      "00052_sticker_thumbnails.sql",
				} {
					raw, err := os.ReadFile(filepath.Join("../../migrations", from))
					if err != nil {
						t.Fatal(err)
					}
					if err := os.WriteFile(filepath.Join(dir, to), raw, 0600); err != nil {
						t.Fatal(err)
					}
				}
				if err := RunGooseMigrations(db, "postgres", dir); err != nil {
					t.Fatal(err)
				}
			case "branch49":
				if err := runPostgresTestMigrationsTo(db, 49); err != nil {
					t.Fatal(err)
				}
			case "branch80":
				if err := runPostgresTestMigrationsTo(db, 80); err != nil {
					t.Fatal(err)
				}
			}
			for round := 0; round < 2; round++ {
				if err := RunGooseMigrations(db, "postgres", "../../migrations"); err != nil {
					t.Fatal(err)
				}
			}
			for _, table := range []string{"conversation_events", "mobile_push_endpoint_revocations", "service_delegation_tokens"} {
				if !db.Migrator().HasTable(table) {
					t.Fatalf("missing %s", table)
				}
			}
			if !db.Migrator().HasColumn("mobile_push_endpoint_revocations", "next_attempt_at") {
				t.Fatal("push recovery missing")
			}
			if !db.Migrator().HasColumn("conversations", "last_event_seq") {
				t.Fatal("V2 events missing")
			}
			if baseline == "main47" {
				var count int64
				if err := db.Table("conversation_events").Count(&count).Error; err != nil || count != 1 {
					t.Fatalf("main history lost: %d %v", count, err)
				}
			}
		})
	}
}
