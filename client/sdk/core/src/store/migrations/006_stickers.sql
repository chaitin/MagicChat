CREATE TABLE stickers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    file_id TEXT UNIQUE,
    size_bytes INTEGER,
    cached_at INTEGER
) WITHOUT ROWID;
CREATE INDEX sticker_cache_age ON stickers(cached_at, file_id) WHERE file_id IS NOT NULL;
CREATE TABLE sticker_catalog (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    initialized INTEGER NOT NULL DEFAULT 0,
    builtin_ids TEXT NOT NULL,
    personal_ids TEXT NOT NULL
);
INSERT INTO sticker_catalog VALUES (1, 0, '[]', '[]');
PRAGMA user_version=6;
