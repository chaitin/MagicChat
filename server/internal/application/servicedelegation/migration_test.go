package servicedelegation

import (
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"reflect"
	"testing"

	"app/internal/config"
	"gorm.io/gorm"
)

func TestLegacyMaintenancePreservesUnconfirmedConfiguration(t *testing.T) {
	for _, operation := range []string{"rotate", "callback", "remove resource"} {
		t.Run(operation, func(t *testing.T) {
			db, clients := jwksDB(t)
			row, _, err := ReadSettings(db, "")
			if err != nil {
				t.Fatal(err)
			}
			var legacy map[string]any
			if err := json.Unmarshal([]byte(row.Payload), &legacy); err != nil {
				t.Fatal(err)
			}
			delete(legacy, "access_model")
			legacy["legacy_metadata"] = "preserve until confirmation"
			legacy["config"] = map[string]any{
				"enabled": true,
				"senders": []any{map[string]any{"client_id": "source", "dpop_jkts": []string{"manual-fingerprint"}}},
				"resources": []any{
					map[string]any{"client_id": "source", "audience": "custom-source-api", "enabled": true, "scopes": []string{"source.read"}},
					map[string]any{"client_id": "other", "audience": "custom-other-api", "enabled": true, "scopes": []string{"other.read"}},
				},
				"policies": []any{map[string]any{"subject_policy": "allowlist", "subject_ids": []string{"approved-user"}}},
			}
			legacy["jwks_snapshots"] = map[string]any{"source": jwksSnapshot{Instance: clients[0].InstanceID}}
			data, err := json.Marshal(legacy)
			if err != nil {
				t.Fatal(err)
			}
			if err := db.Model(&row).Update("payload", string(data)).Error; err != nil {
				t.Fatal(err)
			}
			// Decode both sides identically before comparing preserved JSON fields.
			if err := json.Unmarshal(data, &legacy); err != nil {
				t.Fatal(err)
			}
			changedFields := []string{}
			switch operation {
			case "rotate":
				key, err := rsa.GenerateKey(rand.Reader, 2048)
				if err != nil {
					t.Fatal(err)
				}
				err = db.Transaction(func(tx *gorm.DB) error { return RotateSigningKey(tx, key, row.Version) })
				if err != nil {
					t.Fatal(err)
				}
				changedFields = []string{"activation", "signing_keys", "nonce_key"}
			case "callback":
				after := clients[0]
				after.RedirectURIs = []string{"https://changed.test/callback"}
				err = db.Transaction(func(tx *gorm.DB) error { return InvalidateSenderJWKSOnCallbackChange(tx, clients[0], after) })
				if err != nil {
					t.Fatal(err)
				}
				changedFields = []string{"jwks_snapshots"}
			case "remove resource":
				err = db.Transaction(func(tx *gorm.DB) error { return RemoveClientResource(tx, "source") })
				if err != nil {
					t.Fatal(err)
				}
				cfg := legacy["config"].(map[string]any)
				cfg["resources"] = cfg["resources"].([]any)[1:]
				changedFields = []string{"resource_generations"}
			}
			storedRow, stored, err := ReadSettings(db, "")
			if err != nil || storedRow.Version != row.Version+1 {
				t.Fatalf("maintenance did not advance version: %v", err)
			}
			if stored.Config.Enabled || !stored.RequiresApproval() {
				t.Fatal("maintenance approved the access model")
			}
			if operation == "rotate" && (len(stored.SigningKeys) != 1 || stored.Activation == "" || stored.NonceKey == "") {
				t.Fatal("maintenance did not install signing authority")
			}
			if operation == "callback" && len(stored.JWKSSnapshots) != 0 {
				t.Fatal("callback edit did not invalidate the snapshot")
			}
			var persisted map[string]any
			if err := json.Unmarshal([]byte(storedRow.Payload), &persisted); err != nil {
				t.Fatal(err)
			}
			for _, field := range changedFields {
				delete(legacy, field)
				delete(persisted, field)
			}
			if !reflect.DeepEqual(persisted, legacy) {
				t.Fatal("maintenance changed unconfirmed legacy fields")
			}
			view, version, err := View(db, []config.OIDCClient{clients[0]})
			if err != nil || view.Enabled || !view.ApprovalRequired {
				t.Fatal("legacy configuration became active after maintenance")
			}
			input := Config{Senders: []Sender{{ClientID: "source"}}, Resources: []Resource{{ClientID: "source", Scopes: []string{"source.read"}}}}
			if err := db.Transaction(func(tx *gorm.DB) error { return SaveSettings(tx, clients, version, input, nil, true) }); err != nil {
				t.Fatal(err)
			}
			confirmedRow, confirmed, err := ReadSettings(db, "")
			if err != nil || confirmed.RequiresApproval() || confirmed.AccessModel != RegisteredClientsAccessModel {
				t.Fatal("confirmed migration did not replace legacy access model")
			}
			persisted = nil
			if err := json.Unmarshal([]byte(confirmedRow.Payload), &persisted); err != nil {
				t.Fatal(err)
			}
			cfg := persisted["config"].(map[string]any)
			if _, present := cfg["policies"]; present {
				t.Fatal("confirmed migration retained legacy policies")
			}
			if _, present := cfg["senders"].([]any)[0].(map[string]any)["dpop_jkts"]; present {
				t.Fatal("confirmed migration retained manual fingerprints")
			}
			if cfg["resources"].([]any)[0].(map[string]any)["audience"] != AudienceForClient("source") {
				t.Fatal("confirmed migration retained custom audience")
			}
		})
	}
}

func TestLegacyDelegationRequiresExplicitAdministratorApproval(t *testing.T) {
	db, clients := jwksDB(t)
	input := Config{Enabled: true, Senders: []Sender{{ClientID: "source"}}, Resources: []Resource{{ClientID: "source", Enabled: true, Scopes: []string{"source.read"}}}}
	if err := db.Transaction(func(tx *gorm.DB) error { return SaveSettings(tx, clients, 2, input, nil) }); err != nil {
		t.Fatal(err)
	}
	row, cfg, err := ReadSettings(db, "")
	if err != nil {
		t.Fatal(err)
	}
	priorActivation := cfg.Activation
	var legacy map[string]any
	if err := json.Unmarshal([]byte(row.Payload), &legacy); err != nil {
		t.Fatal(err)
	}
	delete(legacy, "access_model")
	legacy["config"].(map[string]any)["policies"] = []any{map[string]any{"subject_policy": "allowlist", "subject_ids": []string{"only-approved-user"}}}
	data, _ := json.Marshal(legacy)
	if err := db.Model(&row).Update("payload", string(data)).Error; err != nil {
		t.Fatal(err)
	}
	view, version, err := View(db, clients)
	if err != nil || view.Enabled || !view.ApprovalRequired || len(view.Resources) != 1 {
		t.Fatalf("legacy access remained active or configuration lost: %+v %v", view, err)
	}
	jobs, err := PlanJWKSSync(db, clients)
	if err != nil || len(jobs) != 0 {
		t.Fatal("legacy sources acquired keys before administrator confirmation")
	}
	invalid := input
	invalid.Resources = []Resource{{ClientID: "source", Scopes: []string{"*"}}}
	if err := db.Transaction(func(tx *gorm.DB) error { return SaveSettings(tx, clients, version, input, nil) }); err == nil {
		t.Fatal("ordinary save implicitly confirmed the access model")
	}
	if err := db.Transaction(func(tx *gorm.DB) error { return SaveSettings(tx, clients, version, invalid, nil, true) }); err == nil {
		t.Fatal("invalid confirmation accepted")
	}
	view, _, err = View(db, clients)
	if err != nil || view.Enabled || !view.ApprovalRequired {
		t.Fatal("failed save approved the access model")
	}
	if err := db.Transaction(func(tx *gorm.DB) error { return SaveSettings(tx, clients, version, input, nil, true) }); err != nil {
		t.Fatal(err)
	}
	view, _, err = View(db, clients)
	if err != nil || !view.Enabled || view.ApprovalRequired || view.ActivationGeneration == priorActivation {
		t.Fatalf("explicit confirmation did not create a new authorization boundary: %+v %v", view, err)
	}
	_, confirmed, err := ReadSettings(db, "")
	if err != nil || confirmed.AccessModel != RegisteredClientsAccessModel {
		t.Fatal("administrator approval was not persisted")
	}
}
