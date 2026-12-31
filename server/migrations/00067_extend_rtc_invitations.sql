-- +goose Up
ALTER TABLE rtc_sessions ADD COLUMN has_targets boolean NOT NULL DEFAULT false;
ALTER TABLE rtc_targets ADD COLUMN inviter_id uuid;
UPDATE rtc_targets t SET inviter_id=s.created_by FROM rtc_sessions s WHERE s.id=t.session_id;

-- +goose Down
-- +goose StatementBegin
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM rtc_sessions WHERE has_targets) OR
    EXISTS(SELECT 1 FROM rtc_targets t JOIN rtc_sessions s ON s.id=t.session_id WHERE t.inviter_id<>s.created_by) THEN
  RAISE EXCEPTION 'extended meeting destinations exist; preserve their access before rollback';
 END IF;
END $$;
-- +goose StatementEnd
ALTER TABLE rtc_targets DROP COLUMN inviter_id;
ALTER TABLE rtc_sessions DROP COLUMN has_targets;
