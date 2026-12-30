-- 升级在宿主的同一事务内完成；保留 v6 的原图文件 UUID 和写入时间。
ALTER TABLE stickers RENAME TO stickers_v6;
CREATE TABLE stickers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    thumbnail_url TEXT
) WITHOUT ROWID;
CREATE TABLE sticker_cache (
    sticker_id TEXT NOT NULL REFERENCES stickers(id),
    variant TEXT NOT NULL CHECK(variant IN ('original','thumbnail')),
    file_id TEXT NOT NULL UNIQUE,
    size_bytes INTEGER NOT NULL CHECK(size_bytes>0),
    cached_at INTEGER NOT NULL,
    PRIMARY KEY (sticker_id,variant)
) WITHOUT ROWID;
INSERT INTO stickers(id,name,url) SELECT id,name,url FROM stickers_v6;
INSERT INTO sticker_cache
    SELECT id,'original',file_id,size_bytes,coalesce(cached_at,0)
    FROM stickers_v6 WHERE file_id IS NOT NULL AND size_bytes>0;
DROP TABLE stickers_v6;
CREATE INDEX sticker_cache_age ON sticker_cache(cached_at,file_id);
PRAGMA user_version=7;
