-- +goose Up
CREATE TABLE push_installation_tokens (
 installation_id uuid NOT NULL REFERENCES push_installations(id) ON DELETE CASCADE,
 token_kind text NOT NULL CHECK (token_kind = 'voip'),
 environment text NOT NULL CHECK (environment IN ('development','production')),
 provider_token text NOT NULL CHECK (octet_length(provider_token) BETWEEN 8 AND 255),
 updated_at timestamptz NOT NULL,
 PRIMARY KEY(installation_id,token_kind,environment),
 UNIQUE(token_kind,environment,provider_token)
);
ALTER TABLE push_jobs ADD COLUMN token_kind text NOT NULL DEFAULT 'alert' CHECK (token_kind IN ('alert','voip'));
ALTER TABLE push_jobs ADD COLUMN call_uuid text NOT NULL DEFAULT '';
ALTER TABLE push_jobs ADD COLUMN call_expires_at bigint NOT NULL DEFAULT 0;
ALTER TABLE push_jobs ADD COLUMN event_id text NOT NULL DEFAULT '';
CREATE INDEX push_jobs_rtc_priority ON push_jobs(event_type,next_attempt_at) WHERE status IN ('queued','retry');
-- +goose Down
DROP INDEX push_jobs_rtc_priority;
ALTER TABLE push_jobs DROP COLUMN event_id, DROP COLUMN call_expires_at, DROP COLUMN call_uuid, DROP COLUMN token_kind;
DROP TABLE push_installation_tokens;
