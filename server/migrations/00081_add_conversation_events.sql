-- +goose Up
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS last_event_seq bigint NOT NULL DEFAULT 0 CHECK (last_event_seq >= 0);

CREATE TABLE IF NOT EXISTS conversation_events (
    conversation_id uuid NOT NULL,
    seq bigint NOT NULL CHECK (seq > 0),
    event_type varchar(64) NOT NULL,
    message_id uuid,
    message_seq bigint CHECK (message_seq > 0),
    revision bigint,
    payload jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (conversation_id, seq, created_at)
) PARTITION BY RANGE (created_at);

-- 分区由启动维护逻辑创建，服务就绪前必须保证当前周可写。

-- +goose Down
DROP TABLE conversation_events;
ALTER TABLE conversations DROP COLUMN last_event_seq;
