package servicedelegation

import (
	"encoding/json"
	"testing"

	"app/internal/config"
	"gorm.io/gorm"
)

func TestInactiveSenderAllowsRestrictionsButNotExpandedAccess(t *testing.T) {
	for _, lifecycle := range []string{"disabled", "deleted", "recreated with HTTP callback", "recreated with shared HTTPS origin"} {
		for _, edit := range []string{"disable target", "remove target", "narrow scopes", "add scope", "add target", "add source", "enable target", "enable delegation"} {
			t.Run(lifecycle+"/"+edit, func(t *testing.T) {
				db, clients := jwksDB(t)
				healthy := clients[0]
				healthy.ID, healthy.InstanceID = "healthy", "healthy-instance"
				healthy.RedirectURIs = []string{"https://healthy.test/callback"}
				clients = append(clients, healthy,
					config.OIDCClient{ID: "target", InstanceID: "target-instance", CredentialGeneration: "target-credential", ClientSecretHash: "hash"})
				input := Config{Enabled: true, Senders: []Sender{{ClientID: "source"}, {ClientID: "healthy"}}, Resources: []Resource{{ClientID: "target", Enabled: true, Scopes: []string{"target.read", "target.write"}}}}
				if edit == "enable target" {
					input.Resources[0].Enabled = false
				}
				if edit == "enable delegation" {
					input.Enabled = false
				}
				if err := db.Transaction(func(tx *gorm.DB) error { return SaveSettings(tx, clients, 2, input, nil) }); err != nil {
					t.Fatal(err)
				}
				switch lifecycle {
				case "disabled":
					clients[0].Disabled = true
				case "deleted":
					clients = clients[1:]
				case "recreated with HTTP callback", "recreated with shared HTTPS origin":
					clients[0].InstanceID = "unapproved-instance"
					clients[0].CredentialGeneration = "unapproved-credential"
					clients[0].RedirectURIs = []string{"http://login.test/callback"}
					if lifecycle == "recreated with shared HTTPS origin" {
						clients[0].RedirectURIs = healthy.RedirectURIs
					}
				}
				wantSuccess := false
				switch edit {
				case "disable target":
					input.Resources[0].Enabled = false
					wantSuccess = true
				case "remove target":
					input.Resources = nil
					wantSuccess = true
				case "narrow scopes":
					input.Resources[0].Scopes = []string{"target.read"}
					wantSuccess = true
				case "add scope":
					input.Resources[0].Scopes = append(input.Resources[0].Scopes, "target.delete")
				case "add target":
					input.Resources = append(input.Resources, Resource{ClientID: "healthy", Enabled: true, Scopes: []string{"other.read"}})
				case "add source":
					clients = append(clients, config.OIDCClient{ID: "new", InstanceID: "new-instance", CredentialGeneration: "new-credential", ClientSecretHash: "hash", RedirectURIs: []string{"https://new.test/callback"}})
					input.Senders = append(input.Senders, Sender{ClientID: "new"})
				case "enable target":
					input.Resources[0].Enabled = true
				case "enable delegation":
					input.Enabled = true
				}
				err := db.Transaction(func(tx *gorm.DB) error { return SaveSettings(tx, clients, 3, input, nil) })
				if (err == nil) != wantSuccess {
					t.Fatalf("success=%v, error=%v", wantSuccess, err)
				}
				row, stored, err := ReadSettings(db, "")
				if err != nil {
					t.Fatal(err)
				}
				if wantSuccess {
					got, _ := json.Marshal(stored.Config)
					for i := range input.Resources {
						input.Resources[i].Audience = AudienceForClient(input.Resources[i].ClientID)
					}
					want, _ := json.Marshal(input)
					if row.Version != 4 || string(got) != string(want) || stored.Instances["source"] != "instance" {
						t.Fatal("restriction or retained binding was not persisted")
					}
					jobs, err := PlanJWKSSync(db, clients)
					if err != nil || len(jobs) != 1 || jobs[0].ClientID != healthy.ID {
						t.Fatalf("inactive source scheduled or healthy source blocked: %v %v", jobs, err)
					}
				} else if row.Version != 3 {
					t.Fatal("rejected expansion changed settings")
				}
			})
		}
	}
}
