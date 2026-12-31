package documentmigration

import (
	"errors"
	"fmt"
	"gorm.io/gorm"
)

// LockSource is a coarse maintenance fence for legacy writers. The caller must
// retain this transaction until export or staging has finished. It deliberately
// does not lock users or group membership: identity revocation must remain live.
func LockSource(tx *gorm.DB) error {
	var acquired bool
	if err := tx.Raw("SELECT pg_try_advisory_xact_lock(85017326)").Scan(&acquired).Error; err != nil {
		return err
	}
	if !acquired {
		return errors.New("another document migration owns the source lock")
	}
	for _, table := range []string{"projects", "project_groups", "documents", "document_collab_states", "document_office_contents", "document_office_revisions", "document_office_sessions", "document_external_bindings", "temporary_files"} {
		if err := tx.Exec("LOCK TABLE " + table + " IN SHARE MODE NOWAIT").Error; err != nil {
			return fmt.Errorf("source busy; cannot freeze %s", table)
		}
	}
	return nil
}
