-- +goose Up
-- main also used version 47 for conversation events. Repair the missing push
-- schema before advancing that installation; existing branch history is kept.
-- No foreign keys: cleanup must survive session/user/grant cascades.
CREATE TABLE IF NOT EXISTS mobile_push_endpoint_revocations (
    id UUID PRIMARY KEY,
    installation_id UUID NOT NULL,
    send_token_ciphertext BYTEA NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS mobile_push_endpoint_revocations_installation ON mobile_push_endpoint_revocations(installation_id);
CREATE INDEX IF NOT EXISTS mobile_push_endpoint_revocations_created ON mobile_push_endpoint_revocations(created_at);

-- +goose StatementBegin
CREATE OR REPLACE FUNCTION retain_mobile_push_endpoint_revocation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO mobile_push_endpoint_revocations(id, installation_id, send_token_ciphertext)
    VALUES (OLD.id, OLD.installation_id, OLD.send_token_ciphertext)
    ON CONFLICT (id) DO NOTHING;
    RETURN OLD;
END;
$$;
-- +goose StatementEnd
DROP TRIGGER IF EXISTS retain_mobile_push_endpoint_revocation ON user_push_grants;
CREATE TRIGGER retain_mobile_push_endpoint_revocation
    BEFORE DELETE ON user_push_grants
    FOR EACH ROW EXECUTE FUNCTION retain_mobile_push_endpoint_revocation();


ALTER TABLE user_push_grants DROP CONSTRAINT user_push_grants_status_check;
ALTER TABLE user_push_grants ADD CONSTRAINT user_push_grants_status_check CHECK (status IN ('active','disabled','registering'));
ALTER TABLE mobile_push_endpoint_revocations ADD COLUMN next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE mobile_push_endpoint_revocations ADD COLUMN attempts BIGINT NOT NULL DEFAULT 0;
CREATE INDEX mobile_push_endpoint_revocations_due ON mobile_push_endpoint_revocations(next_attempt_at,created_at,id);

-- +goose Down
DELETE FROM user_push_grants WHERE status='registering';
ALTER TABLE user_push_grants DROP CONSTRAINT user_push_grants_status_check;
ALTER TABLE user_push_grants ADD CONSTRAINT user_push_grants_status_check CHECK (status IN ('active','disabled'));
DROP INDEX mobile_push_endpoint_revocations_due;
ALTER TABLE mobile_push_endpoint_revocations DROP COLUMN attempts;
ALTER TABLE mobile_push_endpoint_revocations DROP COLUMN next_attempt_at;
