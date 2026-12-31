-- +goose Up
ALTER TABLE rtc_connections ADD COLUMN cleaned_at timestamptz;
ALTER TABLE rtc_invitations ADD COLUMN resolved_at timestamptz;
ALTER TABLE rtc_outboxes ADD COLUMN completed_at timestamptz;
-- Legacy completion times are unknown: begin their retention window now.
UPDATE rtc_connections SET cleaned_at=now() WHERE status='left' AND cleanup_status='succeeded';
UPDATE rtc_invitations SET resolved_at=now() WHERE status<>'pending';
UPDATE rtc_outboxes o SET completed_at=now()
 WHERE EXISTS(SELECT 1 FROM rtc_sessions s WHERE s.id=o.session_id AND s.version>=o.version)
 AND (o.message_id='' OR EXISTS(SELECT 1 FROM messages m WHERE CAST(m.id AS text)=o.message_id));
CREATE INDEX rtc_connections_completed_retention ON rtc_connections(cleaned_at) WHERE status='left' AND cleanup_status='succeeded';
CREATE INDEX rtc_invitations_completed_retention ON rtc_invitations(resolved_at) WHERE status<>'pending';
CREATE INDEX rtc_outboxes_completed_retention ON rtc_outboxes(completed_at) WHERE completed_at IS NOT NULL;
CREATE INDEX rtc_notification_deliveries_retention ON rtc_notification_deliveries(updated_at) WHERE status IN ('sent','failed','expired','suppressed');
-- +goose Down
DROP INDEX rtc_notification_deliveries_retention;
DROP INDEX rtc_outboxes_completed_retention;
DROP INDEX rtc_invitations_completed_retention;
DROP INDEX rtc_connections_completed_retention;
ALTER TABLE rtc_outboxes DROP COLUMN completed_at;
ALTER TABLE rtc_invitations DROP COLUMN resolved_at;
ALTER TABLE rtc_connections DROP COLUMN cleaned_at;
