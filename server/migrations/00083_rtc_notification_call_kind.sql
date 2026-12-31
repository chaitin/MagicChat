-- +goose Up
ALTER TABLE rtc_notifications ADD COLUMN is_call boolean NOT NULL DEFAULT false;

-- +goose Down
ALTER TABLE rtc_notifications DROP COLUMN is_call;
