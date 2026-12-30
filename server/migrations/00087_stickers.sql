-- +goose Up
CREATE TABLE IF NOT EXISTS stickers (
    id uuid PRIMARY KEY,
    name varchar(32) NOT NULL CHECK (btrim(name) <> ''),
    object_key text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now()
);

-- 内置表情只存在于服务端目录中，不在 stickers 表中。
CREATE TABLE IF NOT EXISTS user_stickers (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    sticker_id varchar(64) NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, sticker_id)
);
CREATE INDEX IF NOT EXISTS user_stickers_list_idx ON user_stickers(user_id, created_at DESC, sticker_id);

-- +goose Down
DROP TABLE user_stickers;
DROP TABLE stickers;
