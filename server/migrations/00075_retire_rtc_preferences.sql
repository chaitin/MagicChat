-- +goose Up
DROP TABLE IF EXISTS rtc_device_preferences;
DROP TABLE IF EXISTS rtc_preferences;
-- +goose Down
-- +goose StatementBegin
DO $$ BEGIN RAISE EXCEPTION 'retired pre-release preferences cannot be restored'; END $$;
-- +goose StatementEnd
