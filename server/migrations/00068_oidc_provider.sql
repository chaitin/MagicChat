-- +goose Up
CREATE TABLE oidc_records (
 kind varchar(32) NOT NULL,
 key varchar(64) NOT NULL,
 client_id text NOT NULL,
 request_id text NOT NULL DEFAULT '',
 subject text NOT NULL DEFAULT '',
 parent_id text NOT NULL DEFAULT '',
 active boolean NOT NULL,
 expires_at timestamptz NOT NULL,
 available_at timestamptz NOT NULL DEFAULT '0001-01-01T00:00:00Z',
 payload text NOT NULL,
 PRIMARY KEY (kind, key)
);
CREATE INDEX oidc_records_client_id_idx ON oidc_records(client_id);
CREATE INDEX oidc_records_request_id_idx ON oidc_records(request_id);
CREATE INDEX oidc_records_parent_id_idx ON oidc_records(parent_id);
CREATE INDEX oidc_records_subject_idx ON oidc_records(subject);
CREATE INDEX oidc_records_expires_at_idx ON oidc_records(expires_at);
CREATE INDEX oidc_records_available_at_idx ON oidc_records(available_at);
CREATE TABLE oidc_client_locks (id text PRIMARY KEY);
-- +goose Down
DROP TABLE oidc_records;
DROP TABLE oidc_client_locks;
