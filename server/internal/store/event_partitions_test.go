package store

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"

	"app/internal/config"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

func TestEventWeekUTCAndRetention(t *testing.T) {
	monday := time.Date(2027, 1, 4, 0, 0, 0, 0, time.UTC)
	before := monday.Add(-time.Second).In(time.FixedZone("UTC+8", 8*3600))
	if got := EventWeekStart(before).Format(eventPartitionLayout); got != "conversation_events_2026_12_28" {
		t.Fatal(got)
	}
	if !EventCutoff(monday, 20).Equal(monday.AddDate(0, 0, -19*7)) || !EventCutoff(monday, 1).Equal(monday) {
		t.Fatal("wrong retention cutoff")
	}
}

func TestPostgresEventPartitionsAndConcurrentAllocation(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("POSTGRES_TEST_DSN"))
	if dsn == "" {
		t.Skip("POSTGRES_TEST_DSN is not configured")
	}
	base, err := OpenPostgres(dsn)
	if err != nil {
		t.Fatal(err)
	}
	schema := "events_test_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if err := base.Exec("CREATE SCHEMA " + schema).Error; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := base.Exec("DROP SCHEMA " + schema + " CASCADE").Error; err != nil {
			t.Error(err)
		}
		pool, _ := base.DB()
		pool.Close()
	})
	scope, err := postgresDSNWithSearchPath(dsn, schema)
	if err != nil {
		t.Fatal(err)
	}
	db, err := OpenPostgres(scope)
	if err != nil {
		t.Fatal(err)
	}
	pool, _ := db.DB()
	defer pool.Close()
	if err := runPostgresTestMigrationsTo(db, 47); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	cfg := config.ConversationEventsConfig{RetentionWeeks: 20, PrecreateWeeks: 2}
	maintain := func(now time.Time) {
		t.Helper()
		if err := MaintainEventPartitions(context.Background(), db, cfg, now); err != nil {
			t.Fatal(err)
		}
	}
	maintain(now)
	maintain(now)
	user := User{ID: uuid.NewString(), Email: "owner@partition.test", Name: "Owner", Avatar: DefaultUserAvatar, PasswordHash: "hash", Status: UserStatusActive}
	if err := db.Create(&user).Error; err != nil {
		t.Fatal(err)
	}
	group := Conversation{ID: uuid.NewString(), Kind: ConversationKindGroup, Name: "Test", Status: ConversationStatusActive, CreatedByUserID: user.ID, PostingPolicy: ConversationPostingPolicyOpen, Visibility: ConversationVisibilityPrivate}
	if err := db.Create(&group).Error; err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	done := make(chan error, 8)
	for i := 0; i < 8; i++ {
		go func() {
			done <- db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
				return AppendConversationEventTx(tx, &ConversationEvent{ConversationID: group.ID, MessageID: uuid.NewString(), MessageSeq: 1, EventType: EventChoiceUpdated})
			})
		}()
	}
	for i := 0; i < 8; i++ {
		if err := <-done; err != nil {
			t.Error(err)
		}
	}
	var events []ConversationEvent
	if err := db.Order("seq").Find(&events).Error; err != nil || len(events) != 8 {
		t.Fatalf("events: %v, err %v", events, err)
	}
	for i, e := range events {
		if e.Seq != int64(i+1) {
			t.Fatal(e.Seq)
		}
	}
	// A view prevents DROP of the expired child. Cleanup must roll back its
	// own DETACH, but cannot roll back creation of the new current partition.
	oldName := EventWeekStart(now).Format(eventPartitionLayout)
	if err := db.Exec("CREATE VIEW retained_events AS SELECT * FROM " + oldName).Error; err != nil {
		t.Fatal(err)
	}
	next := now.AddDate(0, 0, 20*7)
	maintain(next)
	var attached int64
	if err := db.Raw("SELECT count(*) FROM pg_inherits WHERE inhparent='conversation_events'::regclass AND inhrelid IN (to_regclass(?),to_regclass(?))", oldName, EventWeekStart(next).Format(eventPartitionLayout)).Scan(&attached).Error; err != nil || attached != 2 {
		t.Fatalf("current and retained partitions: %d, err %v", attached, err)
	}
	if err := db.Exec("DROP VIEW retained_events").Error; err != nil {
		t.Fatal(err)
	}
	maintain(next)
	var count int64
	if err := db.Model(&ConversationEvent{}).Count(&count).Error; err != nil || count != 0 {
		t.Fatalf("expired events %d: %v", count, err)
	}
	if err := db.First(&group, "id=?", group.ID).Error; err != nil || group.LastEventSeq != 8 {
		t.Fatalf("counter: %d, err: %v", group.LastEventSeq, err)
	}
	if err := runPostgresTestMigrationsDownTo(db, 46); err != nil {
		t.Fatal(err)
	}
}
