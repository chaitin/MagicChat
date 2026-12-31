-- +goose Up
CREATE TABLE rtc_integration_targets (
 integration_id text NOT NULL,session_id uuid NOT NULL,conversation_id uuid NOT NULL,inviter_id uuid NOT NULL,target_type text NOT NULL,target_id uuid NOT NULL,updated_at timestamptz NOT NULL,
 PRIMARY KEY(integration_id,session_id,conversation_id)
);
CREATE TABLE rtc_integration_inboxes (
 id uuid PRIMARY KEY,integration_id text NOT NULL,session_id uuid NOT NULL,event text NOT NULL,version bigint NOT NULL,created_at timestamptz NOT NULL,processed_at timestamptz NOT NULL
);
CREATE INDEX rtc_integration_inbox_retention ON rtc_integration_inboxes(processed_at);
CREATE TABLE rtc_integration_invitations (
 invitation_id uuid PRIMARY KEY,integration_id text NOT NULL,session_id uuid NOT NULL,user_id uuid NOT NULL,inviter_id uuid NOT NULL,call_uuid uuid NOT NULL,
 version bigint NOT NULL,status text NOT NULL,expires_at timestamptz NOT NULL
);
CREATE INDEX rtc_integration_invitation_session ON rtc_integration_invitations(session_id);
CREATE TABLE rtc_integration_terminals (
 integration_id text NOT NULL,session_id uuid NOT NULL,version bigint NOT NULL,ended_at timestamptz NOT NULL,PRIMARY KEY(integration_id,session_id)
);
-- Notification history remains local when RTC state moves to MagicMeet.
ALTER TABLE rtc_notifications DROP CONSTRAINT rtc_notifications_session_id_fkey;
ALTER TABLE rtc_notifications DROP CONSTRAINT rtc_notifications_invitation_id_fkey;

-- +goose Down
-- +goose StatementBegin
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM rtc_integration_inboxes) THEN
  RAISE EXCEPTION 'integrated RTC events exist; retain terminal watermarks and delivery history';
 END IF;
END $$;
-- +goose StatementEnd
ALTER TABLE rtc_notifications ADD CONSTRAINT rtc_notifications_session_id_fkey FOREIGN KEY(session_id) REFERENCES rtc_sessions(id);
ALTER TABLE rtc_notifications ADD CONSTRAINT rtc_notifications_invitation_id_fkey FOREIGN KEY(invitation_id) REFERENCES rtc_invitations(id);
DROP TABLE rtc_integration_terminals;
DROP TABLE rtc_integration_invitations;
DROP TABLE rtc_integration_inboxes;
DROP TABLE rtc_integration_targets;
