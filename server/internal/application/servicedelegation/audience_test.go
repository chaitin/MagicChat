package servicedelegation

import (
	"encoding/json"
	"testing"

	"app/internal/config"
	"gorm.io/gorm"
)

func TestResourceAudienceIsDerivedFromClientID(t *testing.T) {
	db, clients := jwksDB(t)
	clients = append(clients, config.OIDCClient{ID: "target", InstanceID: "target-instance", CredentialGeneration: "target-generation", ClientSecretHash: "hash", RedirectURIs: []string{"https://target.test/callback"}})
	input := Config{Resources: []Resource{{ClientID: "target", Audience: "source", Scopes: []string{"target.read"}}}}
	if err := db.Transaction(func(tx *gorm.DB) error { return SaveSettings(tx, clients, 2, input, nil) }); err != nil {
		t.Fatal(err)
	}
	view, _, err := View(db, clients)
	if err != nil || view.Resources[0].Audience != "target-api" {
		t.Fatalf("configured audience was not derived: %+v %v", view, err)
	}
	if input.Resources[0].Audience != "source" {
		t.Fatal("save mutated caller-owned data")
	}
	// A target selection change must compute a new audience on the next save.
	input.Resources[0].ClientID = "source"
	input.Resources[0].Scopes = []string{"source.read"}
	if err := db.Transaction(func(tx *gorm.DB) error { return SaveSettings(tx, clients, 3, input, nil) }); err != nil {
		t.Fatal(err)
	}
	view, _, err = View(db, clients)
	if err != nil || view.Resources[0].Audience != "source-api" {
		t.Fatalf("target change kept old audience: %+v %v", view, err)
	}
	// Stored custom audiences from older versions do not remain effective.
	row, cfg, err := ReadSettings(db, "")
	if err != nil {
		t.Fatal(err)
	}
	cfg.Config.Resources[0].Audience = "legacy-custom-api"
	data, _ := json.Marshal(cfg)
	if err := db.Model(&row).Update("payload", string(data)).Error; err != nil {
		t.Fatal(err)
	}
	view, _, err = View(db, clients)
	if err != nil || view.Resources[0].Audience != "source-api" {
		t.Fatalf("legacy audience remained active: %+v %v", view, err)
	}
}
