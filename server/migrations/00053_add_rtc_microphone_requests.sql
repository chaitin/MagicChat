-- +goose Up
ALTER TABLE rtc_participants ADD COLUMN microphone_request_id text NOT NULL DEFAULT '';
ALTER TABLE rtc_participants ADD COLUMN microphone_requested_by text NOT NULL DEFAULT '';
ALTER TABLE rtc_participants ADD COLUMN microphone_request_expires_at timestamptz;
ALTER TABLE rtc_participants ADD COLUMN microphone_request_connection_id text NOT NULL DEFAULT '';
CREATE INDEX rtc_microphone_request_expiry ON rtc_participants(microphone_request_expires_at) WHERE microphone_request_expires_at IS NOT NULL;
ALTER TABLE rtc_rooms ADD COLUMN reconcile_failures integer NOT NULL DEFAULT 0;
CREATE INDEX rtc_connections_room_work ON rtc_connections(room_id,status);
CREATE INDEX rtc_connections_recovery_expiry ON rtc_connections(recovery_deadline) WHERE status <> 'left';
CREATE INDEX rtc_connections_activation_expiry ON rtc_connections(activation_deadline) WHERE status <> 'left';
CREATE INDEX rtc_sessions_deadline_work ON rtc_sessions(deadline) WHERE status <> 'ended';
CREATE INDEX rtc_invitations_deadline_work ON rtc_invitations(expires_at) WHERE status = 'pending';

-- +goose Down
DROP INDEX rtc_invitations_deadline_work;
DROP INDEX rtc_sessions_deadline_work;
DROP INDEX rtc_connections_activation_expiry;
DROP INDEX rtc_connections_recovery_expiry;
DROP INDEX rtc_connections_room_work;
ALTER TABLE rtc_rooms DROP COLUMN reconcile_failures;
DROP INDEX rtc_microphone_request_expiry;
ALTER TABLE rtc_participants DROP COLUMN microphone_request_connection_id;
ALTER TABLE rtc_participants DROP COLUMN microphone_request_expires_at;
ALTER TABLE rtc_participants DROP COLUMN microphone_requested_by;
ALTER TABLE rtc_participants DROP COLUMN microphone_request_id;
