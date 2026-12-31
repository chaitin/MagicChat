-- +goose Up
CREATE TABLE rtc_request_permits (
 scope text NOT NULL, key text NOT NULL, digest text NOT NULL, user_id uuid NOT NULL,
 category varchar(16) NOT NULL CHECK(category IN ('create','invite','join')),
 cost integer NOT NULL CHECK(cost > 0), created_at timestamptz NOT NULL,
 rejected_code text NOT NULL DEFAULT '', rejected_status integer NOT NULL DEFAULT 0,
 PRIMARY KEY(scope,key)
);
CREATE INDEX rtc_request_permits_user_window ON rtc_request_permits(user_id,category,created_at);
CREATE INDEX rtc_request_permits_retention ON rtc_request_permits(created_at);

-- +goose Down
DROP TABLE rtc_request_permits;
