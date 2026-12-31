package documentmigration

import (
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

type Fence struct {
	ProjectID          string    `json:"project_id"`
	SourceInstance     string    `json:"source_instance"`
	Status             string    `json:"status"`
	PublicationStarted bool      `json:"publication_started"`
	TargetOrigin       string    `json:"target_origin"`
	PackageSHA256      string    `json:"package_sha256"`
	UpdatedAt          time.Time `json:"updated_at"`
}

// Freeze must be called under LockSource after external editors have flushed.
func Freeze(tx *gorm.DB, instance string, projects []string) error {
	if id, err := uuid.Parse(instance); err != nil || id.String() != instance {
		return errors.New("invalid source instance UUID")
	}
	if len(projects) == 0 {
		return errors.New("no projects selected")
	}
	for _, project := range projects {
		var existing Fence
		result := tx.Table("document_migration_projects").Where("project_id = ?", project).Find(&existing)
		if result.Error != nil {
			return errors.New("migration fence schema missing; apply database migration 00082 first")
		}
		if result.RowsAffected > 0 {
			if existing.SourceInstance != instance {
				return errors.New("project belongs to another migration instance")
			}
			if existing.Status == "completed" {
				return fmt.Errorf("project %s already migrated", project)
			}
			continue
		}
		if err := tx.Exec("INSERT INTO document_migration_projects(project_id,source_instance,status)VALUES(?,?,'frozen')", project, instance).Error; err != nil {
			return err
		}
	}
	return nil
}

func Complete(tx *gorm.DB, instance, target, sha string, projects []string) error {
	if target == "" || len(sha) != 64 || len(projects) == 0 {
		return errors.New("missing verified migration receipt")
	}
	for _, project := range projects {
		var fence Fence
		if err := tx.Table("document_migration_projects").Where("project_id = ?", project).Take(&fence).Error; err != nil {
			return errors.New("project must be persistently frozen before finalizing")
		}
		if fence.SourceInstance != instance {
			return errors.New("migration instance mismatch")
		}
		if fence.Status == "completed" {
			if fence.TargetOrigin != target || fence.PackageSHA256 != sha {
				return errors.New("project already finalized with another receipt")
			}
			continue
		}
		if err := tx.Exec("UPDATE document_migration_projects SET status='completed',target_origin=?,package_sha256=?,updated_at=now() WHERE project_id=? AND source_instance=? AND status='frozen'", target, sha, project, instance).Error; err != nil {
			return err
		}
	}
	return nil
}

// Abort only releases a pre-cutover fence. Callers must keep target copies
// isolated and prove the package has not published any group permissions.
func Abort(tx *gorm.DB, instance string, projects []string) error {
	if len(projects) == 0 {
		return errors.New("no frozen projects selected")
	}
	for _, project := range projects {
		var fence Fence
		if err := tx.Table("document_migration_projects").Where("project_id = ?", project).Take(&fence).Error; err != nil {
			return err
		}
		if fence.SourceInstance != instance || fence.Status != "frozen" || fence.PublicationStarted {
			return errors.New("only matching pre-cutover frozen projects can be aborted")
		}
	}
	return tx.Exec("DELETE FROM document_migration_projects WHERE project_id IN ? AND source_instance = ? AND status='frozen'", projects, instance).Error
}

// RequireFrozen validates the persistent source guard before any target write.
func RequireFrozen(tx *gorm.DB, instance, target, sha string, projects []string) error {
	if target == "" || len(sha) != 64 || len(projects) == 0 {
		return errors.New("missing verified migration receipt")
	}
	for _, project := range projects {
		var fence Fence
		if err := tx.Table("document_migration_projects").Where("project_id = ? AND source_instance = ?", project, instance).Take(&fence).Error; err != nil {
			return errors.New("run freeze before importing this project")
		}
		if fence.Status != "frozen" && fence.Status != "completed" {
			return errors.New("invalid source migration state")
		}
		if fence.Status == "completed" && (fence.TargetOrigin != target || fence.PackageSHA256 != sha) {
			return errors.New("project already finalized with another receipt")
		}
	}
	return nil
}
