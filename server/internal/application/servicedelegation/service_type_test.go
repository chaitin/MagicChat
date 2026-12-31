package servicedelegation

import (
	"testing"

	"app/internal/config"
	"gorm.io/gorm"
)

func TestResourceScopesFollowRegisteredServiceType(t *testing.T) {
	for _, tc := range []struct {
		name, id, label, serviceType, scope string
		valid                               bool
	}{
		{"custom document ID", "docs-west", "Meeting", "document", "magicdoc.documents.read", true},
		{"custom meeting ID", "conference-prod", "Documents", "meeting", "magicmeet.meetings.read", true},
		{"ID does not override type", "magicdoc", "Documents", "meeting", "magicmeet.meetings.read", true},
		{"meeting rejects documents", "arbitrary", "Documents", "meeting", "magicdoc.documents.read", false},
		{"document rejects meetings", "arbitrary", "Meeting", "document", "magicmeet.meetings.read", false},
		{"document rejects custom scope", "arbitrary", "Documents", "document", "custom.read", false},
		{"general ID is arbitrary", "magicmeet", "Meeting", "general", "custom.read", true},
		{"legacy type stays general", "magicdoc", "Documents", "", "custom.read", true},
		{"general rejects unknown reserved operation", "arbitrary", "Meeting", "general", "magicmeet.media.connect", false},
		{"unknown type rejected", "arbitrary", "Meeting", "invalid", "custom.read", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db, clients := jwksDB(t)
			clients = append(clients, config.OIDCClient{ID: tc.id, Name: tc.label, ServiceType: tc.serviceType, InstanceID: "target-instance", CredentialGeneration: "target-generation", ClientSecretHash: "hash"})
			input := Config{Resources: []Resource{{ClientID: tc.id, Scopes: []string{tc.scope}, Enabled: true}}}
			err := db.Transaction(func(tx *gorm.DB) error { return SaveSettings(tx, clients, 2, input, nil) })
			if (err == nil) != tc.valid {
				t.Fatalf("valid = %v, error = %v", tc.valid, err)
			}
		})
	}
}
