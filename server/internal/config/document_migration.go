package config

// DocumentMigrationConfig excludes online-service settings and initialization
// side effects such as creating push credential keys.
type DocumentMigrationConfig struct {
	Database DatabaseConfig
	Storage  StorageConfig
}

func LoadDocumentMigration() (DocumentMigrationConfig, error) {
	var cfg DocumentMigrationConfig
	var err error
	cfg.Database, err = loadDatabaseConfig()
	if err != nil {
		return cfg, err
	}
	cfg.Storage, err = loadStorageConfig()
	return cfg, err
}
