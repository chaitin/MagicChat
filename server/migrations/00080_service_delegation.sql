-- +goose Up
-- Instances live in the original client registry, independently of login generation.
UPDATE oidc_settings SET payload = jsonb_set(payload::jsonb, '{clients}',
 (SELECT COALESCE(jsonb_agg(c || jsonb_build_object('client_instance_id', gen_random_uuid()::text,
 'credential_generation', gen_random_uuid()::text)), '[]'::jsonb)
 FROM jsonb_array_elements(COALESCE(NULLIF(payload::jsonb->'clients', 'null'::jsonb), '[]'::jsonb)) c))::text,
 version = version + 1 WHERE payload::jsonb ? 'clients';
CREATE TABLE service_delegation_settings (
 id integer PRIMARY KEY CHECK (id = 1), version bigint NOT NULL,
 payload text NOT NULL, updated_at timestamptz NOT NULL
);
INSERT INTO service_delegation_settings VALUES (1, 1, '{}', CURRENT_TIMESTAMP);
CREATE TABLE service_delegation_sender_keys (
 jkt text PRIMARY KEY, owner_instance text NOT NULL, credential_generation text NOT NULL,
 active boolean NOT NULL, created_at timestamptz NOT NULL, retired_at timestamptz
);
CREATE INDEX delegation_key_owner ON service_delegation_sender_keys(owner_instance);
CREATE TABLE service_delegation_origins (
 id text PRIMARY KEY, source_instance text NOT NULL, grant_id text NOT NULL,
 source_client_id text NOT NULL, subject text NOT NULL, parent_id text NOT NULL,
 source_generation bigint NOT NULL, credential_generation text NOT NULL,
 activation_generation text NOT NULL, expires_at timestamptz NOT NULL,
 UNIQUE(source_instance, grant_id)
);
CREATE INDEX delegation_origin_parent ON service_delegation_origins(parent_id);
CREATE INDEX delegation_origin_expiry ON service_delegation_origins(expires_at);
CREATE TABLE service_delegation_targets (
 id text PRIMARY KEY, origin_id text NOT NULL REFERENCES service_delegation_origins(id),
 target_instance text NOT NULL, target_client_id text NOT NULL, audience text NOT NULL,
 sid text NOT NULL UNIQUE, scopes text NOT NULL, identity_context text NOT NULL,
 approval_source text NOT NULL, policy_version bigint NOT NULL,
 resource_generation text NOT NULL, policy_generation text NOT NULL,
 credential_generation text NOT NULL, revoked boolean NOT NULL,
 UNIQUE(origin_id, target_instance)
);
CREATE INDEX delegation_target_dependency ON service_delegation_targets(target_instance);
CREATE TABLE service_delegation_tokens (
 jti text PRIMARY KEY, target_id text NOT NULL REFERENCES service_delegation_targets(id),
 scopes text NOT NULL, jkt text NOT NULL, issued_at timestamptz NOT NULL,
 expires_at timestamptz NOT NULL, revoked boolean NOT NULL
);
CREATE INDEX delegation_token_target ON service_delegation_tokens(target_id);
CREATE INDEX delegation_token_expiry ON service_delegation_tokens(expires_at);
CREATE TABLE service_delegation_proof_replays (
 purpose text NOT NULL, jkt text NOT NULL, jti text NOT NULL,
 created_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
 PRIMARY KEY(purpose, jkt, jti)
);
CREATE INDEX delegation_replay_expiry ON service_delegation_proof_replays(expires_at);
CREATE INDEX oidc_source_grant_active ON oidc_records(client_id, request_id, kind) WHERE active AND kind IN ('access', 'refresh');
-- +goose Down
-- Reverting code must retain identity, revocation, key ownership and replay history.
-- +goose StatementBegin
DO $$ BEGIN RAISE EXCEPTION 'service delegation security history must be retained; roll back application code only'; END $$;
-- +goose StatementEnd
