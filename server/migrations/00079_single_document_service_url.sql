-- +goose Up
-- Keep the address clients already use; an explicitly disabled module stays disabled.
WITH address_changes AS (
  SELECT document_service_url AS old_url, document_public_url AS new_url
  FROM app_settings
  WHERE document_public_url IS NOT NULL AND document_public_url <> ''
    AND document_service_url IS NOT NULL AND document_service_url <> ''
)
UPDATE document_external_bindings
SET service_url = (SELECT new_url FROM address_changes WHERE old_url = document_external_bindings.service_url)
WHERE service_url IN (SELECT old_url FROM address_changes);

UPDATE app_settings
SET document_service_url = document_public_url
WHERE document_public_url IS NOT NULL AND document_public_url <> ''
  AND (document_service_url IS NULL OR document_service_url <> '');
ALTER TABLE app_settings DROP COLUMN document_public_url;

-- +goose Down
ALTER TABLE app_settings ADD COLUMN document_public_url text;
