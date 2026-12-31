-- +goose Up
ALTER TABLE user_sessions ADD COLUMN parent_session_id uuid REFERENCES user_sessions(id) ON DELETE CASCADE;
CREATE INDEX user_sessions_parent_session_index ON user_sessions(parent_session_id) WHERE parent_session_id IS NOT NULL;
-- +goose Down
DELETE FROM user_sessions WHERE parent_session_id IS NOT NULL;
ALTER TABLE user_sessions DROP COLUMN parent_session_id;
