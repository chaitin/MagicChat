-- +goose Up
-- ALTER on the partitioned parent also updates every message partition.
ALTER TABLE messages ADD COLUMN content_version bigint NOT NULL DEFAULT 1
  CHECK (content_version >= 1 AND content_version <= 9007199254740991);

-- +goose Down
ALTER TABLE messages DROP COLUMN content_version;
