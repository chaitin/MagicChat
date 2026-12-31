-- +goose Up
CREATE TABLE rtc_device_preferences (
 user_id uuid NOT NULL, device_id text NOT NULL, ring_enabled boolean NOT NULL DEFAULT true,
 updated_at timestamptz NOT NULL, PRIMARY KEY(user_id,device_id)
);
ALTER TABLE user_push_grants ADD COLUMN rtc_device_id text NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE user_push_grants DROP COLUMN rtc_device_id;
DROP TABLE rtc_device_preferences;
