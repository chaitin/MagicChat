-- +goose Up
DROP VIEW IF EXISTS document_message_access;
DROP INDEX IF EXISTS messages_document_card_url_index;
-- Historical document content and mappings remain available to migration tools.

-- +goose Down
-- The retired message-derived access model is not restored on downgrade.
