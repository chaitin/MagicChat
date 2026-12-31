-- +goose Up
ALTER TABLE stickers ADD COLUMN IF NOT EXISTS thumbnail_object_key text;

-- +goose Down
ALTER TABLE stickers DROP COLUMN thumbnail_object_key;
