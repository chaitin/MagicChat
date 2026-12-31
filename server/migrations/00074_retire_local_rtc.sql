-- +goose Up
-- Meetings have never shipped from this database. Retain account preferences,
-- notification jobs and integration watermarks; the meeting service owns state.
DROP TABLE rtc_targets,rtc_connections,rtc_participants,rtc_user_leases,
 rtc_invitations,rtc_rooms,rtc_idempotencies,rtc_request_permits,
 rtc_outboxes,rtc_webhook_inboxes,rtc_sessions;

-- +goose Down
-- +goose StatementBegin
DO $$ BEGIN RAISE EXCEPTION 'local meeting engine has been retired'; END $$;
-- +goose StatementEnd
