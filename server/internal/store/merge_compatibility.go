package store

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"gorm.io/gorm"
)

// Main and the integration branch independently released versions 48–52.
// Preserve their migration ledgers and replay only the branch schema skipped by
// an existing main database. The transaction also makes interrupted upgrades retryable.
func repairMainMigrationOverlap(db *gorm.DB, dir string) error {
	if !db.Migrator().HasTable("goose_db_version") {
		return nil
	}
	return db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SELECT pg_advisory_xact_lock(706431205)").Error; err != nil {
			return err
		}
		var version int64
		if err := tx.Table("goose_db_version").Select("COALESCE(MAX(version_id), 0)").Where("is_applied = TRUE").Scan(&version).Error; err != nil {
			return err
		}
		if version < 48 || version > 52 || tx.Migrator().HasTable("mobile_push_endpoint_revocations") || tx.Migrator().HasTable("user_friendships") {
			return nil
		}
		names := []string{"00048_push_registration_recovery.sql", "00049_pin_push_job_submission.sql", "00050_add_rtc.sql", "00051_add_rtc_notifications.sql", "00052_add_rtc_retention_timestamps.sql"}
		for index, name := range names {
			if int64(index+48) > version {
				break
			}
			raw, err := os.ReadFile(filepath.Join(dir, name))
			if err != nil {
				return err
			}
			up := strings.SplitN(string(raw), "-- +goose Down", 2)[0]
			if err := tx.Exec(up).Error; err != nil {
				return fmt.Errorf("repair main migration overlap %s: %w", name, err)
			}
		}
		return nil
	})
}
