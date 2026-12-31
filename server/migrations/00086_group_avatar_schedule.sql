-- +goose Up
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS avatar_next_generate_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS conversations_avatar_due_idx ON conversations (avatar_next_generate_at, id)
    WHERE avatar_next_generate_at IS NOT NULL;

-- +goose Down
DROP INDEX conversations_avatar_due_idx;
ALTER TABLE conversations DROP COLUMN avatar_next_generate_at;
