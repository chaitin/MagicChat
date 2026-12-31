-- +goose Up
CREATE TABLE oidc_settings (
 id integer PRIMARY KEY CHECK (id = 1),
 version bigint NOT NULL,
 enabled boolean NOT NULL,
 payload text NOT NULL,
 updated_at timestamptz NOT NULL
);
INSERT INTO oidc_settings (id, version, enabled, payload, updated_at)
 VALUES (1, 1, FALSE, '{}', CURRENT_TIMESTAMP);
-- +goose Down
DROP TABLE oidc_settings;
