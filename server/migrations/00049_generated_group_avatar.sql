-- +goose Up
ALTER TABLE conversations ADD COLUMN generated_avatar VARCHAR(512) NOT NULL DEFAULT '';
ALTER TABLE conversations ADD COLUMN avatar_generated_at TIMESTAMPTZ;

-- +goose Down
ALTER TABLE conversations DROP COLUMN avatar_generated_at;
ALTER TABLE conversations DROP COLUMN generated_avatar;
