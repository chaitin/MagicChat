package document

import (
	"context"
	"testing"
	"time"

	"app/internal/config"
	"app/internal/store"
)

func TestServiceRejectsDocumentsWithoutUsableProvider(t *testing.T) {
	db := openDocumentTestDB(t)
	owner := insertDocumentTestUser(t, db, "provider@example.com", time.Now())
	project := insertDocumentTestProject(t, db, owner, "Provider", time.Now())
	for _, tt := range []struct {
		name     string
		provider *ExternalDocumentService
	}{
		{"missing", nil},
		{"empty configuration", NewExternalDocumentService(db, config.MagicDocConfig{}, nil)},
		{"disabled external", NewExternalDocumentService(db, config.MagicDocConfig{ExternalURL: "https://docs.example"}, nil)},
	} {
		t.Run(tt.name, func(t *testing.T) {
			service := NewService(Dependencies{DB: db, Provider: tt.provider})
			for _, kind := range []string{"", "document", "markdown", "spreadsheet", "presentation", "pdf", "diagram"} {
				_, err := service.Create(context.Background(), CreateCommand{
					AccountID: owner.ID, ProjectID: project.ID,
					Kind:         Field[string]{Present: true, Value: KindDocument},
					DocumentType: Field[string]{Present: kind != "", Value: kind},
					Title:        Field[string]{Present: true, Value: "Cannot save"},
				})
				if ErrorCodeOf(err) != CodeServiceUnavailable {
					t.Fatalf("%s: %v", kind, err)
				}
			}
			var count int64
			if err := db.Model(&store.Document{}).Where("kind = ?", KindDocument).Count(&count).Error; err != nil || count != 0 {
				t.Fatalf("unusable documents persisted: %d, %v", count, err)
			}
			if _, err := service.Create(context.Background(), CreateCommand{AccountID: owner.ID, ProjectID: project.ID, Kind: Field[string]{Present: true, Value: KindFolder}, Title: Field[string]{Present: true, Value: "Folder"}}); err != nil {
				t.Fatal(err)
			}
		})
	}
}
