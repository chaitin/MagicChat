-- +goose Up
CREATE TABLE rtc_sessions (
 id uuid PRIMARY KEY, conversation_id uuid NOT NULL, kind varchar(16) NOT NULL CHECK (kind IN ('call','meeting')),
 media_mode varchar(16) NOT NULL CHECK (media_mode IN ('audio','video')), created_by uuid NOT NULL,
 status varchar(24) NOT NULL, version bigint NOT NULL, locked boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL, started_at timestamptz, ended_at timestamptz, deadline timestamptz, end_reason text NOT NULL DEFAULT ''
);
CREATE INDEX rtc_sessions_conversation ON rtc_sessions(conversation_id, created_at);
CREATE UNIQUE INDEX rtc_one_meeting_per_group ON rtc_sessions(conversation_id) WHERE kind = 'meeting' AND status <> 'ended';
CREATE TABLE rtc_rooms (
 id uuid PRIMARY KEY, session_id uuid NOT NULL UNIQUE REFERENCES rtc_sessions(id), name text NOT NULL UNIQUE,
 sid text NOT NULL DEFAULT '', status varchar(24) NOT NULL, cleanup_status varchar(24) NOT NULL,
 operation text NOT NULL DEFAULT '', operation_started_at timestamptz, next_attempt_at timestamptz NOT NULL, last_error text NOT NULL DEFAULT ''
);
CREATE INDEX rtc_rooms_work ON rtc_rooms(next_attempt_at);
CREATE TABLE rtc_participants (
 session_id uuid NOT NULL REFERENCES rtc_sessions(id), user_id uuid NOT NULL, role varchar(24) NOT NULL,
 removed boolean NOT NULL DEFAULT false, microphone_blocked boolean NOT NULL DEFAULT false, audio_blocked boolean NOT NULL DEFAULT false,
 permission_version bigint NOT NULL, hand_raised boolean NOT NULL DEFAULT false, PRIMARY KEY(session_id, user_id)
);
CREATE TABLE rtc_connections (
 id uuid PRIMARY KEY, session_id uuid NOT NULL REFERENCES rtc_sessions(id), room_id uuid NOT NULL REFERENCES rtc_rooms(id), user_id uuid NOT NULL,
 login_session_id uuid NOT NULL, device_id text NOT NULL, identity text NOT NULL UNIQUE, generation bigint NOT NULL,
 sid text NOT NULL DEFAULT '', status varchar(24) NOT NULL, transport_status varchar(24) NOT NULL, media_authorization_status varchar(24) NOT NULL,
 allocated_at timestamptz NOT NULL, join_deadline timestamptz NOT NULL, activation_deadline timestamptz, first_ready_at timestamptz,
 recovery_started_at timestamptz, recovery_deadline timestamptz, credential bytea, credential_hash text NOT NULL DEFAULT '', credential_expires_at timestamptz NOT NULL,
 admission_id text NOT NULL DEFAULT '', admission_deadline timestamptz, permission_version bigint NOT NULL, applied_permission_version bigint NOT NULL DEFAULT 0,
 cleanup_status varchar(24) NOT NULL, left_reason text NOT NULL DEFAULT '', UNIQUE(session_id,user_id,generation)
);
CREATE UNIQUE INDEX rtc_one_connection_per_user ON rtc_connections(session_id,user_id) WHERE status <> 'left';
CREATE INDEX rtc_connections_session ON rtc_connections(session_id);
CREATE INDEX rtc_connections_deadlines ON rtc_connections(join_deadline) WHERE status <> 'left';
CREATE TABLE rtc_invitations (
 id uuid PRIMARY KEY, session_id uuid NOT NULL REFERENCES rtc_sessions(id), inviter_id uuid NOT NULL, user_id uuid NOT NULL,
 status varchar(24) NOT NULL, expires_at timestamptz NOT NULL, login_session_id text NOT NULL DEFAULT '', device_id text NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX rtc_one_pending_invitation ON rtc_invitations(session_id,user_id) WHERE status = 'pending';
CREATE INDEX rtc_invitations_user ON rtc_invitations(user_id,expires_at);
CREATE TABLE rtc_user_leases (
 user_id uuid PRIMARY KEY, session_id uuid NOT NULL REFERENCES rtc_sessions(id), connection_id text NOT NULL DEFAULT '', status varchar(24) NOT NULL
);
CREATE TABLE rtc_idempotencies (
 scope text NOT NULL, key text NOT NULL, digest text NOT NULL, session_id text NOT NULL DEFAULT '', connection_id text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL, PRIMARY KEY(scope,key)
);
CREATE INDEX rtc_idempotencies_retention ON rtc_idempotencies(created_at);
CREATE TABLE rtc_outboxes (
 id uuid PRIMARY KEY, session_id uuid NOT NULL REFERENCES rtc_sessions(id), message_id text NOT NULL DEFAULT '', event text NOT NULL, version bigint NOT NULL, created_at timestamptz NOT NULL
);
CREATE INDEX rtc_outboxes_delivery ON rtc_outboxes(created_at,id);
CREATE TABLE rtc_webhook_inboxes (id text PRIMARY KEY, payload bytea, created_at timestamptz NOT NULL, processed_at timestamptz);
CREATE TABLE rtc_preferences (user_id uuid PRIMARY KEY, receive_calls varchar(16) NOT NULL DEFAULT 'members', do_not_disturb boolean NOT NULL DEFAULT false, updated_at timestamptz NOT NULL);

-- +goose Down
DROP TABLE rtc_preferences;
DROP TABLE rtc_webhook_inboxes;
DROP TABLE rtc_outboxes;
DROP TABLE rtc_idempotencies;
DROP TABLE rtc_user_leases;
DROP TABLE rtc_invitations;
DROP TABLE rtc_connections;
DROP TABLE rtc_participants;
DROP TABLE rtc_rooms;
DROP TABLE rtc_sessions;
