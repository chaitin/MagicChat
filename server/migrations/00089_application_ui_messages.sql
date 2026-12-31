-- +goose Up
CREATE TABLE message_ui_search (
  message_id uuid PRIMARY KEY REFERENCES message_registry(id) ON DELETE CASCADE,
  search_text text NOT NULL
);
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
CREATE INDEX message_ui_search_text_trgm ON message_ui_search USING gin (search_text public.gin_trgm_ops);

-- Do not reference conversation membership: versions survive leave/rejoin and
-- message retention. Account deletion is the only cascading lifetime boundary.
CREATE TABLE message_ui_choice_versions (
  conversation_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version bigint NOT NULL DEFAULT 0 CHECK (version >= 0 AND version <= 9007199254740991),
  PRIMARY KEY (conversation_id, user_id)
);

-- +goose StatementBegin
CREATE FUNCTION remove_unavailable_ui_search() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.revoked_at IS NOT NULL OR NEW.deleted_at IS NOT NULL THEN
  DELETE FROM message_ui_search WHERE message_id=NEW.id;
 END IF;
 RETURN NEW;
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER message_ui_search_availability AFTER UPDATE OF revoked_at, deleted_at ON message_registry
FOR EACH ROW EXECUTE FUNCTION remove_unavailable_ui_search();

CREATE TABLE app_ui_send_requests (
 app_id uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
 request_id varchar(128) NOT NULL,
 fingerprint varchar(64) NOT NULL,
 status varchar(16) NOT NULL CHECK (status IN ('idle','running','succeeded')),
 lease_id varchar(36) NOT NULL DEFAULT '',
 lease_until timestamptz NOT NULL,
 conversation_id text NOT NULL DEFAULT '',
 message_id text NOT NULL DEFAULT '',
 PRIMARY KEY (app_id,request_id)
);
CREATE TABLE ui_ingest_buckets (key text PRIMARY KEY, tokens double precision NOT NULL, bytes double precision NOT NULL, updated_at timestamptz NOT NULL);
CREATE TABLE ui_ingest_leases (id uuid PRIMARY KEY, app_id uuid NOT NULL, memory_bytes bigint NOT NULL CHECK(memory_bytes>=0), expires_at timestamptz NOT NULL);
CREATE INDEX ui_ingest_leases_expiry ON ui_ingest_leases(expires_at);
CREATE INDEX ui_ingest_leases_app ON ui_ingest_leases(app_id);
CREATE TABLE message_ui_assets (file_id uuid PRIMARY KEY REFERENCES temporary_files(id) ON DELETE CASCADE, created_at timestamptz NOT NULL);
CREATE TABLE message_ui_attachments (
 message_id uuid NOT NULL REFERENCES message_registry(id) ON DELETE CASCADE,
 file_id uuid NOT NULL REFERENCES message_ui_assets(file_id) ON DELETE CASCADE,
 PRIMARY KEY(message_id,file_id)
);
CREATE INDEX message_ui_attachments_file ON message_ui_attachments(file_id);

-- +goose Down
DROP TABLE message_ui_attachments;
DROP TABLE message_ui_assets;
DROP TABLE ui_ingest_leases;
DROP TABLE ui_ingest_buckets;
DROP TABLE app_ui_send_requests;
DROP TRIGGER message_ui_search_availability ON message_registry;
DROP FUNCTION remove_unavailable_ui_search();
DROP TABLE message_ui_choice_versions;
DROP TABLE message_ui_search;
