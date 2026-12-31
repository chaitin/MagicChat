-- +goose Up
CREATE TABLE document_external_bindings (
 document_id uuid PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
 service_url text NOT NULL,
 remote_key text NOT NULL,
 source_sha256 text NOT NULL,
 created_at timestamptz NOT NULL,
 UNIQUE(service_url, remote_key)
);
ALTER TABLE documents DROP CONSTRAINT documents_engine_check;
ALTER TABLE documents ADD CONSTRAINT documents_engine_check CHECK (
 (kind='folder' AND content_engine IS NULL) OR
 (kind='document' AND (
  content_engine='external' OR
  (content_engine='yjs' AND document_type IN ('document','markdown','file','mindmap','spreadsheet')) OR
  (content_engine='magicdoc' AND document_type IN ('document','spreadsheet','presentation','pdf','diagram'))
 )));
-- +goose Down
-- +goose StatementBegin
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM documents WHERE content_engine='external') THEN
  RAISE EXCEPTION 'External document bindings exist; keep compatible application code and restore data explicitly';
 END IF;
END $$;
-- +goose StatementEnd
ALTER TABLE documents DROP CONSTRAINT documents_engine_check;
ALTER TABLE documents ADD CONSTRAINT documents_engine_check CHECK (
 (kind='folder' AND content_engine IS NULL) OR
 (kind='document' AND ((content_engine='yjs' AND document_type IN ('document','markdown','file','mindmap','spreadsheet')) OR
 (content_engine='magicdoc' AND document_type IN ('document','spreadsheet','presentation','pdf','diagram')))));
DROP TABLE document_external_bindings;
