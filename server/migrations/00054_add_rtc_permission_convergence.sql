-- +goose Up
ALTER TABLE rtc_connections ADD COLUMN permission_pending_since timestamptz;
UPDATE rtc_connections SET permission_pending_since=now() WHERE (status <> 'left' AND permission_version <> applied_permission_version) OR (status='left' AND cleanup_status <> 'succeeded');
CREATE INDEX rtc_pending_permission_age ON rtc_connections(permission_pending_since) WHERE (status <> 'left' OR cleanup_status <> 'succeeded') AND permission_pending_since IS NOT NULL;
CREATE INDEX rtc_inflight_admission_quota ON rtc_connections(id) WHERE admission_id <> '' AND sid = '' AND cleanup_status <> 'succeeded';
CREATE INDEX rtc_pending_invitation_quota ON rtc_invitations(expires_at) WHERE status = 'pending';

-- +goose Down
DROP INDEX rtc_pending_invitation_quota;
DROP INDEX rtc_inflight_admission_quota;
DROP INDEX rtc_pending_permission_age;
ALTER TABLE rtc_connections DROP COLUMN permission_pending_since;
