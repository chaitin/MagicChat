-- +goose Up
ALTER TABLE app_settings ADD COLUMN meeting_public_url text;

-- +goose Down
ALTER TABLE app_settings DROP COLUMN meeting_public_url;
