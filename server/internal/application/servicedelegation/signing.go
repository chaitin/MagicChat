package servicedelegation

import (
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"

	"github.com/go-jose/go-jose/v3"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

func RotateSigningKey(db *gorm.DB, key *rsa.PrivateKey, expectedVersion int64, compromised ...string) error {
	row, cfg, err := ReadSettings(db, "UPDATE")
	if err != nil {
		return err
	}
	if row.Version != expectedVersion {
		return ErrConflict
	}
	remove := ""
	if len(compromised) > 0 {
		remove = compromised[0]
	}
	if remove != "" {
		found := false
		for _, k := range cfg.SigningKeys {
			if k.KeyID == remove {
				found = true
			}
		}
		if !found {
			return invalid("委托签名密钥不存在")
		}
	}
	// Every rotation replaces the entire signing set. Advance activation as well:
	// a target caching old public keys must not renew a lease on an old grant.
	cfg.Activation = uuid.NewString()
	cfg.SigningKeys = []jose.JSONWebKey{{Key: key, KeyID: uuid.NewString(), Algorithm: "RS256", Use: "sig"}}
	if cfg.NonceKey == "" {
		b := make([]byte, 32)
		if _, err = rand.Read(b); err != nil {
			return err
		}
		cfg.NonceKey = base64.RawURLEncoding.EncodeToString(b)
	}
	return writeSettingsFields(db, row, map[string]any{
		"activation": cfg.Activation, "signing_keys": cfg.SigningKeys, "nonce_key": cfg.NonceKey,
	})
}
