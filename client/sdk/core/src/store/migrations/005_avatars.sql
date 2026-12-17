-- 仅索引头像；文件由账号文件宿主以独立随机 UUID 保存，不进入消息附件引用和配额。
CREATE TABLE avatar_cache (
  kind TEXT NOT NULL CHECK(kind IN ('users','groups','apps')),
  id BLOB NOT NULL,
  source TEXT NOT NULL,
  file_id TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK(size_bytes>0),
  checked_at INTEGER NOT NULL,
  PRIMARY KEY(kind,id)
) WITHOUT ROWID;
CREATE INDEX avatar_age ON avatar_cache(checked_at);
PRAGMA user_version=5;
