-- +goose Up
CREATE TABLE document_external_migrations (
 id uuid PRIMARY KEY,
 document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
 previous_key text NOT NULL,
 current_key text NOT NULL,
 source_sha256 text NOT NULL,
 backup_object_key text NOT NULL,
 created_at timestamptz NOT NULL,
 UNIQUE(document_id, previous_key, source_sha256)
);
-- +goose Down
-- +goose StatementBegin
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM document_external_migrations) THEN
  RAISE EXCEPTION 'Native rich migrations exist; preserve the source backup and migration audit';
 END IF;
END $$;
-- +goose StatementEnd
DROP TABLE document_external_migrations;
