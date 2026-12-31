-- +goose Up
ALTER TABLE rtc_sessions ADD COLUMN targeted boolean NOT NULL DEFAULT false;
ALTER TABLE rtc_sessions ALTER COLUMN conversation_id DROP NOT NULL;
ALTER TABLE rtc_sessions ADD CONSTRAINT rtc_session_destination CHECK (
 (targeted AND kind='meeting' AND conversation_id IS NULL) OR
 (NOT targeted AND conversation_id IS NOT NULL)
);
CREATE TABLE rtc_targets (
 session_id uuid NOT NULL REFERENCES rtc_sessions(id), type varchar(16) NOT NULL CHECK (type IN ('group','user')),
 id uuid NOT NULL, conversation_id uuid NOT NULL,
 PRIMARY KEY(session_id,type,id), UNIQUE(session_id,conversation_id)
);
CREATE INDEX rtc_targets_conversation ON rtc_targets(conversation_id,session_id);

-- +goose Down
-- Existing shared meetings and their chat records must remain addressable.
-- +goose StatementBegin
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM rtc_sessions WHERE targeted) THEN
  RAISE EXCEPTION 'shared meetings exist; keep migration 66 to preserve their access';
 END IF;
END $$;
-- +goose StatementEnd
DROP TABLE rtc_targets;
ALTER TABLE rtc_sessions DROP CONSTRAINT rtc_session_destination;
ALTER TABLE rtc_sessions ALTER COLUMN conversation_id SET NOT NULL;
ALTER TABLE rtc_sessions DROP COLUMN targeted;
