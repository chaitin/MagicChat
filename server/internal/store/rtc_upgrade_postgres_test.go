package store

import (
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestPostgresRTCUpgradePreservesPushMigrationHistory(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("POSTGRES_TEST_DSN"))
	if dsn == "" {
		t.Skip("POSTGRES_TEST_DSN is not configured")
	}
	base, err := OpenPostgres(dsn)
	if err != nil {
		t.Fatal(err)
	}
	baseSQL, _ := base.DB()
	defer baseSQL.Close()
	schema := "rtc_upgrade_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if err = base.Exec("CREATE SCHEMA " + quotePostgresTestIdentifier(schema)).Error; err != nil {
		t.Fatal(err)
	}
	defer func() { _ = base.Exec("DROP SCHEMA " + quotePostgresTestIdentifier(schema) + " CASCADE").Error }()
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
	if err = runPostgresTestMigrationsTo(db, 49); err != nil {
		t.Fatalf("migrate existing push release: %v", err)
	}
	if db.Migrator().HasTable("rtc_sessions") {
		t.Fatal("RTC reused an existing push version")
	}
	if !db.Migrator().HasTable("mobile_push_endpoint_revocations") || !db.Migrator().HasColumn("mobile_push_jobs", "submission_token_ciphertext") {
		t.Fatal("push schema not preserved")
	}
	if err = runPostgresTestMigrationsTo(db, 73); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	user, session, invitation := uuid.NewString(), uuid.NewString(), uuid.NewString()
	notification := RTCNotification{ID: uuid.NewString(), SessionID: session, InvitationID: invitation, UserID: user, Event: "rtc.invitation.created", CreatedAt: now, ExpiresAt: now.Add(time.Minute)}
	if err := db.Omit("IsCall").Create(&notification).Error; err != nil {
		t.Fatal(err)
	}
	// Seed only columns that existed in migration 73 before upgrading.
	if err := db.Table("rtc_integration_invitations").Create(map[string]any{
		"invitation_id": invitation, "integration_id": "meet", "session_id": session, "user_id": user,
		"inviter_id": uuid.NewString(), "call_uuid": invitation, "version": 1, "status": "pending", "expires_at": notification.ExpiresAt,
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := RunGooseMigrations(db, "postgres", "../../migrations"); err != nil {
		t.Fatal(err)
	}
	if !db.Migrator().HasColumn(&AppSettings{}, "MeetingPublicURL") {
		t.Fatal("meeting module configuration was not migrated")
	}
	var migrated RTCNotification
	if err := db.First(&migrated, "id = ?", notification.ID).Error; err != nil || migrated.IsCall {
		t.Fatalf("legacy notification must not trigger VoIP: isCall=%v err=%v", migrated.IsCall, err)
	}
	for _, table := range []string{"rtc_sessions", "rtc_rooms", "rtc_connections", "rtc_participants", "rtc_invitations", "rtc_user_leases", "rtc_targets", "rtc_preferences", "rtc_device_preferences", "rtc_idempotencies", "rtc_request_permits", "rtc_outboxes", "rtc_webhook_inboxes"} {
		if db.Migrator().HasTable(table) {
			t.Fatalf("local engine table remains: %s", table)
		}
	}
	for _, table := range []string{"rtc_notifications", "rtc_notification_deliveries", "rtc_integration_targets", "rtc_integration_inboxes", "rtc_integration_events", "rtc_integration_invitations", "rtc_integration_terminals", "mobile_push_endpoint_revocations"} {
		if !db.Migrator().HasTable(table) {
			t.Fatalf("host table removed: %s", table)
		}
	}
	var count int64
	for _, model := range []any{&RTCNotification{}, &RTCIntegrationInvitation{}} {
		if err := db.Model(model).Count(&count).Error; err != nil || count != 1 {
			t.Fatalf("host history lost: %d %v", count, err)
		}
	}
	if err := RunGooseMigrations(db, "postgres", "../../migrations"); err != nil {
		t.Fatalf("migration restart: %v", err)
	}
}
