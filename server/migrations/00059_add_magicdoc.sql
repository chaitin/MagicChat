-- +goose Up
ALTER TABLE documents ADD COLUMN content_engine text;
ALTER TABLE documents ADD COLUMN content_epoch bigint NOT NULL DEFAULT 1;
ALTER TABLE documents ADD COLUMN metadata_version bigint NOT NULL DEFAULT 1;
UPDATE documents SET content_engine = 'yjs' WHERE kind = 'document';
ALTER TABLE documents ADD CONSTRAINT documents_engine_check CHECK (
  (kind = 'folder' AND content_engine IS NULL) OR
  (kind = 'document' AND content_engine IS NOT NULL AND
    ((document_type = 'document' AND content_engine IN ('yjs','magicdoc')) OR
     (document_type <> 'document' AND content_engine = 'yjs')))
);
ALTER TABLE documents ADD CONSTRAINT documents_epoch_check CHECK (content_epoch > 0 AND metadata_version > 0);

CREATE TABLE document_office_revisions (
 id uuid PRIMARY KEY, document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
 revision_no bigint NOT NULL CHECK (revision_no > 0), object_key text NOT NULL UNIQUE,
 sha256 text NOT NULL CHECK (length(sha256) = 64), size_bytes bigint NOT NULL CHECK (size_bytes > 0),
 source text NOT NULL, created_at timestamptz NOT NULL,
 UNIQUE (document_id, revision_no), UNIQUE (document_id, id)
);
CREATE TABLE document_office_sessions (
 id uuid PRIMARY KEY, document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
 document_key text NOT NULL UNIQUE, generation bigint NOT NULL CHECK (generation > 0),
 content_epoch bigint NOT NULL, base_revision_id uuid NOT NULL, last_saved_revision_id uuid NOT NULL,
 state text NOT NULL CHECK (state IN ('opening','active','finalizing','recovering','sealed')),
 next_save_seq bigint NOT NULL DEFAULT 0, published_save_seq bigint NOT NULL DEFAULT 0,
 last_saved_at timestamptz, last_error text NOT NULL DEFAULT '', created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
 UNIQUE(document_id,generation), UNIQUE(document_id,id),
 FOREIGN KEY(document_id,base_revision_id) REFERENCES document_office_revisions(document_id,id),
 FOREIGN KEY(document_id,last_saved_revision_id) REFERENCES document_office_revisions(document_id,id)
);
CREATE UNIQUE INDEX document_office_active_session ON document_office_sessions(document_id) WHERE state <> 'sealed';
CREATE TABLE document_office_contents (
 document_id uuid PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
 current_revision_id uuid NOT NULL, current_session_id uuid,
 FOREIGN KEY(document_id,current_revision_id) REFERENCES document_office_revisions(document_id,id),
 FOREIGN KEY(document_id,current_session_id) REFERENCES document_office_sessions(document_id,id)
);
CREATE TABLE document_office_participants (
 id uuid PRIMARY KEY, session_id uuid NOT NULL REFERENCES document_office_sessions(id) ON DELETE CASCADE,
 user_id uuid NOT NULL REFERENCES users(id), user_session_id uuid NOT NULL,
 connection_id text NOT NULL, revoked_at timestamptz, created_at timestamptz NOT NULL,
 UNIQUE(session_id,user_session_id,connection_id)
);
CREATE TABLE document_office_save_requests (
 id uuid PRIMARY KEY, session_id uuid NOT NULL REFERENCES document_office_sessions(id) ON DELETE CASCADE,
 save_seq bigint NOT NULL, source text NOT NULL, status text NOT NULL,
 revision_id uuid REFERENCES document_office_revisions(id), last_error text NOT NULL DEFAULT '',
 lease_until timestamptz, attempts integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
 UNIQUE(session_id,save_seq), CHECK(status IN ('queued','processing','recovering','persisted','failed'))
);
CREATE UNIQUE INDEX document_office_pending_save ON document_office_save_requests(session_id) WHERE status IN ('queued','processing','recovering');
CREATE TABLE document_office_callbacks (
 id uuid PRIMARY KEY, session_id uuid NOT NULL REFERENCES document_office_sessions(id) ON DELETE CASCADE,
 digest text NOT NULL, status integer NOT NULL, state text NOT NULL, object_key text NOT NULL,
 revision_id uuid REFERENCES document_office_revisions(id), payload bytea, last_error text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL, UNIQUE(session_id,digest)
);
CREATE TABLE document_office_idempotencies (
 id text PRIMARY KEY, request_hash text NOT NULL, result_id uuid NOT NULL, created_at timestamptz NOT NULL
);
CREATE TABLE document_migrations (
 id uuid PRIMARY KEY, document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
 source_revision bigint NOT NULL DEFAULT 0, source_hash text NOT NULL DEFAULT '', converter_version text NOT NULL,
 state text NOT NULL, fence bigint NOT NULL DEFAULT 1, lease_until timestamptz, source_epoch bigint NOT NULL,
 source_state bytea, snapshot_object_key text NOT NULL DEFAULT '', revision_id uuid REFERENCES document_office_revisions(id),
 report bytea, last_error text NOT NULL DEFAULT '', created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX document_migration_active ON document_migrations(document_id) WHERE state IN ('quiescing','frozen','converting','recovering');
CREATE UNIQUE INDEX document_migration_source ON document_migrations(document_id,source_hash,converter_version) WHERE source_hash <> '' AND state <> 'aborted';

-- +goose Down
-- Refuse a downgrade that would expose Office documents to a Yjs-only server.
-- +goose StatementBegin
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM documents WHERE content_engine = 'magicdoc') THEN
  RAISE EXCEPTION 'MagicDoc documents exist; restore a compatible application version';
 END IF;
END $$;
-- +goose StatementEnd
DROP TABLE document_migrations;
DROP TABLE document_office_idempotencies;
DROP TABLE document_office_callbacks;
DROP TABLE document_office_save_requests;
-- Earlier installations of migration 59 retain this table and its foreign keys.
DROP TABLE IF EXISTS document_office_events;
DROP TABLE document_office_participants;
DROP TABLE document_office_contents;
DROP TABLE document_office_sessions;
DROP TABLE document_office_revisions;
ALTER TABLE documents DROP CONSTRAINT documents_engine_check;
ALTER TABLE documents DROP CONSTRAINT documents_epoch_check;
ALTER TABLE documents DROP COLUMN content_engine;
ALTER TABLE documents DROP COLUMN content_epoch;
ALTER TABLE documents DROP COLUMN metadata_version;
