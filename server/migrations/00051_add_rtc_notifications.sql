-- +goose Up
CREATE TABLE rtc_notifications (
 id uuid PRIMARY KEY, session_id uuid NOT NULL REFERENCES rtc_sessions(id),
 invitation_id uuid NOT NULL REFERENCES rtc_invitations(id), user_id uuid NOT NULL,
 event text NOT NULL, created_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
 UNIQUE(invitation_id,event)
);
CREATE INDEX rtc_notifications_dispatch ON rtc_notifications(expires_at,created_at);
CREATE TABLE rtc_notification_deliveries (
 id uuid PRIMARY KEY, notification_id uuid NOT NULL REFERENCES rtc_notifications(id),
 grant_id uuid NOT NULL REFERENCES user_push_grants(id) ON DELETE CASCADE, user_id uuid NOT NULL,
 route_hash bytea NOT NULL UNIQUE, route_ciphertext bytea,
 status varchar(24) NOT NULL, attempts integer NOT NULL DEFAULT 0, next_attempt_at timestamptz NOT NULL,
 locked_at timestamptz, lock_token text NOT NULL DEFAULT '', last_error_code text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
 UNIQUE(notification_id,grant_id)
);
CREATE INDEX rtc_notification_deliveries_dispatch ON rtc_notification_deliveries(status,next_attempt_at);
ALTER TABLE rtc_user_leases ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE rtc_rooms ADD COLUMN last_reconciled_at timestamptz;

CREATE INDEX rtc_connections_credential_retention ON rtc_connections(credential_expires_at) WHERE credential IS NOT NULL;
CREATE INDEX rtc_webhook_inboxes_retention ON rtc_webhook_inboxes(processed_at) WHERE processed_at IS NOT NULL;

-- +goose Down
DROP INDEX rtc_connections_credential_retention;
DROP INDEX rtc_webhook_inboxes_retention;
ALTER TABLE rtc_rooms DROP COLUMN last_reconciled_at;
ALTER TABLE rtc_user_leases DROP COLUMN updated_at;
DROP TABLE rtc_notification_deliveries;
DROP TABLE rtc_notifications;
