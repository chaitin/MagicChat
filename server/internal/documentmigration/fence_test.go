package documentmigration

import (
	"strings"
	"testing"

	"gorm.io/gorm"
)

func TestRequireFrozenChecksCompletedReceiptBeforeTargetWrites(t *testing.T) {
	db := database(t)
	if err := db.Table("document_migration_projects").AutoMigrate(&Fence{}); err != nil {
		t.Fatal(err)
	}
	target, sha := "https://docs.invalid/admin/v1", strings.Repeat("a", 64)
	frozen := Fence{ProjectID: projectID, SourceInstance: instanceID, Status: "frozen"}
	completed := Fence{ProjectID: documentID, SourceInstance: instanceID, Status: "completed", TargetOrigin: target, PackageSHA256: sha}
	for _, fence := range []Fence{frozen, completed} {
		if err := db.Table("document_migration_projects").Create(&fence).Error; err != nil {
			t.Fatal(err)
		}
	}
	for _, scenario := range []struct {
		name, instance, target, sha string
		projects                    []string
		allowed                     bool
	}{
		{"frozen", instanceID, target, sha, []string{projectID}, true},
		{"completed same receipt", instanceID, target, sha, []string{documentID}, true},
		{"mixed same receipt", instanceID, target, sha, []string{projectID, documentID}, true},
		{"completed different origin", instanceID, "https://other.invalid/admin/v1", sha, []string{documentID}, false},
		{"completed changed package", instanceID, target, strings.Repeat("b", 64), []string{documentID}, false},
		{"mixed different origin", instanceID, "https://other.invalid/admin/v1", sha, []string{projectID, documentID}, false},
		{"different instance", ownerID, target, sha, []string{documentID}, false},
		{"missing fence", instanceID, target, sha, []string{ownerID}, false},
		{"empty selection", instanceID, target, sha, nil, false},
		{"missing target", instanceID, "", sha, []string{documentID}, false},
		{"missing digest", instanceID, target, "", []string{documentID}, false},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			writes := 0
			err := db.Transaction(func(tx *gorm.DB) error {
				if err := RequireFrozen(tx, scenario.instance, scenario.target, scenario.sha, scenario.projects); err != nil {
					return err
				}
				writes++ // The remote import is reachable only after the guard.
				return nil
			})
			if (err == nil) != scenario.allowed {
				t.Fatalf("allowed=%v: %v", scenario.allowed, err)
			}
			if !scenario.allowed && writes != 0 {
				t.Fatal("target writes started before receipt validation")
			}
		})
	}
}
