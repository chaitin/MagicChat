-- +goose Up
ALTER TABLE app_settings ADD COLUMN document_service_url text;
ALTER TABLE app_settings ADD COLUMN document_public_url text;

-- +goose Down
ALTER TABLE app_settings DROP COLUMN document_public_url;
ALTER TABLE app_settings DROP COLUMN document_service_url;
