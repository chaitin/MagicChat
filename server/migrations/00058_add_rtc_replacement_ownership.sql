-- +goose Up
ALTER TABLE rtc_connections
    ADD COLUMN replacement_login_session_id text NOT NULL DEFAULT '',
    ADD COLUMN replacement_device_id text NOT NULL DEFAULT '';

-- Recover the owner of an in-flight takeover from its durable operation record.
UPDATE rtc_connections c
SET replacement_login_session_id = split_part(pending.scope, ':', 2),
    replacement_device_id = split_part(pending.scope, ':', 3)
FROM (
    SELECT DISTINCT ON (connection_id) connection_id, scope
    FROM rtc_idempotencies
    WHERE split_part(scope, ':', 4) = 'takeover'
    ORDER BY connection_id, created_at DESC, key DESC
) pending
WHERE c.id::text = pending.connection_id AND c.status = 'left' AND c.left_reason = 'superseded';

-- +goose Down
ALTER TABLE rtc_connections
    DROP COLUMN replacement_device_id,
    DROP COLUMN replacement_login_session_id;
