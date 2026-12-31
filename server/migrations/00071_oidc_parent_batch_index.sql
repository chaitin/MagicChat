-- +goose Up
-- Batch renewal constrains the client as well as (kind, key). A covering index
-- prevents scanning all of one client's registrations for a full SID batch.
CREATE INDEX oidc_records_client_batch_idx ON oidc_records (kind, client_id, active, key) INCLUDE (subject, parent_id);

-- +goose Down
DROP INDEX oidc_records_client_batch_idx;
