-- +goose Up
ALTER TABLE rtc_connections ADD COLUMN credential_key_id text NOT NULL DEFAULT '';
CREATE INDEX rtc_credential_key_retirement ON rtc_connections(credential_key_id,credential_expires_at) WHERE credential IS NOT NULL AND status <> 'left';

-- +goose Down
DROP INDEX rtc_credential_key_retirement;
ALTER TABLE rtc_connections DROP COLUMN credential_key_id;
