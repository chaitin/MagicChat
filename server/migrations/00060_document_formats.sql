-- +goose Up
ALTER TABLE documents ADD COLUMN initial_markdown text NOT NULL DEFAULT '';
ALTER TABLE documents ADD COLUMN original_object_key text NOT NULL DEFAULT '';
ALTER TABLE documents ADD COLUMN file_type text NOT NULL DEFAULT '';
ALTER TABLE documents ADD COLUMN original_file_type text NOT NULL DEFAULT '';
UPDATE documents SET file_type='docx' WHERE content_engine='magicdoc';
ALTER TABLE documents DROP CONSTRAINT documents_type_check;
ALTER TABLE documents ADD CONSTRAINT documents_type_check CHECK (
 (kind='folder' AND document_type IS NULL) OR
 (kind='document' AND document_type IN ('document','file','markdown','mindmap','spreadsheet','presentation','pdf','diagram')));
ALTER TABLE documents DROP CONSTRAINT documents_engine_check;
ALTER TABLE documents ADD CONSTRAINT documents_engine_check CHECK (
 (kind='folder' AND content_engine IS NULL) OR
 (kind='document' AND content_engine IS NOT NULL AND
 ((content_engine='yjs' AND document_type IN ('document','markdown','file','mindmap','spreadsheet')) OR
 (content_engine='magicdoc' AND document_type IN ('document','spreadsheet','presentation','pdf','diagram')))));
ALTER TABLE documents ADD CONSTRAINT documents_file_type_check CHECK (
 content_engine IS DISTINCT FROM 'magicdoc' OR
 (document_type='document' AND file_type='docx') OR
 (document_type='spreadsheet' AND file_type='xlsx') OR
 (document_type='presentation' AND file_type='pptx') OR
 (document_type='pdf' AND file_type='pdf') OR
 (document_type='diagram' AND file_type IN ('vsdx','vssx','vstx','vsdm','vssm','vstm')));
-- +goose Down
-- +goose StatementBegin
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM documents WHERE content_engine='magicdoc' AND document_type<>'document') THEN
 RAISE EXCEPTION 'Office formats exist; restore a compatible server';
 END IF;
END $$;
-- +goose StatementEnd
ALTER TABLE documents DROP CONSTRAINT documents_file_type_check;
ALTER TABLE documents DROP COLUMN initial_markdown;
ALTER TABLE documents DROP COLUMN original_object_key;
ALTER TABLE documents DROP COLUMN original_file_type;
ALTER TABLE documents DROP COLUMN file_type;
ALTER TABLE documents DROP CONSTRAINT documents_engine_check;
ALTER TABLE documents ADD CONSTRAINT documents_engine_check CHECK (
 (kind='folder' AND content_engine IS NULL) OR
 (kind='document' AND content_engine IS NOT NULL AND ((document_type='document' AND content_engine IN ('yjs','magicdoc')) OR (document_type<>'document' AND content_engine='yjs'))));

ALTER TABLE documents DROP CONSTRAINT documents_type_check;
ALTER TABLE documents ADD CONSTRAINT documents_type_check CHECK (
 (kind='folder' AND document_type IS NULL) OR
 (kind='document' AND document_type IN ('document','file','markdown','mindmap','spreadsheet')));
