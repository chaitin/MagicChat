-- +goose Up
ALTER TABLE third_party_login_states ADD COLUMN desktop_challenge varchar(43) NOT NULL DEFAULT '';
ALTER TABLE third_party_login_states ADD COLUMN desktop_code_hash varchar(64);
ALTER TABLE third_party_login_states ADD COLUMN desktop_user_id uuid REFERENCES users(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX third_party_login_states_desktop_code_hash_idx
    ON third_party_login_states (desktop_code_hash) WHERE desktop_code_hash IS NOT NULL;

-- +goose Down
DELETE FROM third_party_login_states WHERE desktop_challenge <> '';
DROP INDEX third_party_login_states_desktop_code_hash_idx;
ALTER TABLE third_party_login_states DROP COLUMN desktop_user_id;
ALTER TABLE third_party_login_states DROP COLUMN desktop_code_hash;
ALTER TABLE third_party_login_states DROP COLUMN desktop_challenge;
