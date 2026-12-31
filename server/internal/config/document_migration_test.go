package config

import "testing"

func TestDocumentMigrationNeedsOnlySourceSettings(t *testing.T) {
	for key, value := range map[string]string{
		"POSTGRES_DB": "migration", "POSTGRES_USER": "migration", "POSTGRES_PASSWORD": "test-only", "POSTGRES_HOST": "127.0.0.1", "POSTGRES_PORT": "5432",
		"AWS_ENDPOINT_URL_S3": "http://127.0.0.1:9000", "AWS_REGION": "test", "AWS_ACCESS_KEY_ID": "test", "AWS_SECRET_ACCESS_KEY": "test-only",
		"PUBLIC_ASSETS_BUCKET": "public", "PRIVATE_ASSETS_BUCKET": "private", "TEMPORARY_ASSETS_BUCKET": "temporary",
		"ADMIN_PASSWORD": "", "AI_ASSISTANT_SECRET": "", "ASRMODEL_API_KEY": "", "PUSH_GATEWAY_SERVER_KEY": "invalid-online-setting",
	} {
		t.Setenv(key, value)
	}
	cfg, err := LoadDocumentMigration()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Storage.Buckets.Private != "private" || cfg.Database.DSN == "" {
		t.Fatal("missing source config")
	}
}
