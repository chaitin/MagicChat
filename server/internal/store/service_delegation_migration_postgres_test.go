package store

import (
	"encoding/json"
	"os"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func TestPostgresServiceDelegationUpgradeClientLists(t *testing.T) {
	dsn := os.Getenv("POSTGRES_TEST_DSN")
	if dsn == "" {
		t.Skip("POSTGRES_TEST_DSN not configured")
	}
	base, err := OpenPostgres(dsn)
	if err != nil {
		t.Fatal(err)
	}
	baseSQL, _ := base.DB()
	defer baseSQL.Close()
	for _, tc := range []struct {
		name, payload string
		clients       int
	}{
		{"missing", `{"issuer":"https://chat.example"}`, 0},
		{"null", `{"issuer":"https://chat.example","clients":null}`, 0},
		{"empty", `{"issuer":"https://chat.example","clients":[]}`, 0},
		{"registered", `{"issuer":"https://chat.example","clients":[{"client_id":"existing","generation":7,"client_secret_hash":"existing-hash"}]}`, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			schema := "delegation_upgrade_" + strings.ReplaceAll(uuid.NewString(), "-", "")
			if err := base.Exec("CREATE SCHEMA " + quotePostgresTestIdentifier(schema)).Error; err != nil {
				t.Fatal(err)
			}
			defer base.Exec("DROP SCHEMA " + quotePostgresTestIdentifier(schema) + " CASCADE")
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
			if err = runPostgresTestMigrationsTo(db, 79); err != nil {
				t.Fatal(err)
			}
			if err = db.Model(&OIDCSettings{}).Where("id = ?", 1).Updates(map[string]any{"payload": tc.payload, "version": 5}).Error; err != nil {
				t.Fatal(err)
			}
			if err = RunGooseMigrations(db, "postgres", "../../migrations"); err != nil {
				t.Fatalf("upgrade %s client list: %v", tc.name, err)
			}
			var row OIDCSettings
			if err = db.First(&row, "id = ?", 1).Error; err != nil {
				t.Fatal(err)
			}
			var cfg struct {
				Issuer  string `json:"issuer"`
				Clients []struct {
					ID         string `json:"client_id"`
					Instance   string `json:"client_instance_id"`
					Credential string `json:"credential_generation"`
					Generation int64  `json:"generation"`
					SecretHash string `json:"client_secret_hash"`
				} `json:"clients"`
			}
			if err = json.Unmarshal([]byte(row.Payload), &cfg); err != nil {
				t.Fatal(err)
			}
			if cfg.Issuer != "https://chat.example" || len(cfg.Clients) != tc.clients {
				t.Fatalf("migration changed configuration: %s", row.Payload)
			}
			if tc.name != "missing" && cfg.Clients == nil {
				t.Fatal("client list was not normalized to an array")
			}
			if tc.clients > 0 {
				c := cfg.Clients[0]
				if _, err = uuid.Parse(c.Instance); err != nil {
					t.Fatal("client instance was not generated")
				}
				if _, err = uuid.Parse(c.Credential); err != nil {
					t.Fatal("credential generation was not generated")
				}
				if c.ID != "existing" || c.Generation != 7 || c.SecretHash != "existing-hash" {
					t.Fatal("migration changed existing client credentials")
				}
			}
		})
	}
}
