-- +goose Up
ALTER TABLE rtc_integration_invitations ADD COLUMN deliverable boolean NOT NULL DEFAULT false,
 ADD COLUMN delivery_version bigint NOT NULL DEFAULT 0,
 ADD COLUMN conversation_id uuid,
 ADD COLUMN disabled_devices bytea;

-- +goose Down
ALTER TABLE rtc_integration_invitations DROP COLUMN deliverable, DROP COLUMN delivery_version,
 DROP COLUMN conversation_id, DROP COLUMN disabled_devices;
