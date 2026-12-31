-- +goose Up
CREATE TABLE rtc_integration_events (
 seq bigserial PRIMARY KEY,
 id uuid NOT NULL UNIQUE,
 integration_id text NOT NULL,
 session_id uuid NOT NULL,
 event text NOT NULL,
 version bigint NOT NULL,
 payload jsonb NOT NULL,
 created_at timestamptz NOT NULL
);

-- +goose Down
DROP TABLE rtc_integration_events;
