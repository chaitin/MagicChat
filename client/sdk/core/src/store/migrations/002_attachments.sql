-- 文件以账号目录下的规范 UUID 命名，不保存临时 URL，也不用外部文件名拼路径。
CREATE TABLE attachments (
  file_id TEXT PRIMARY KEY, size_bytes INTEGER NOT NULL CHECK(size_bytes>=0),
  created_at INTEGER NOT NULL, last_accessed_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX attachment_access ON attachments(last_accessed_at);
-- 消息允许多次引用同一资源。保留最后一个已失效引用，直到收到新的有效引用。
CREATE TABLE attachment_refs (
  file_id TEXT NOT NULL, message_row INTEGER NOT NULL, live INTEGER NOT NULL,
  PRIMARY KEY(file_id,message_row)
) WITHOUT ROWID;
CREATE INDEX attachment_message ON attachment_refs(message_row);
CREATE TRIGGER attachment_insert AFTER INSERT ON messages
WHEN new.revoked=0 AND instr(new.data,'"file_id"')>0 BEGIN
  INSERT OR REPLACE INTO attachment_refs
    SELECT DISTINCT lower(value),new.local_id,1 FROM json_tree(new.data,'$.body') WHERE key='file_id' AND type='text';
END;
CREATE TRIGGER attachment_confirm AFTER UPDATE OF data ON messages
WHEN new.revoked=0 AND old.seq IS NULL AND new.seq IS NOT NULL AND instr(new.data,'"file_id"')>0 BEGIN
  INSERT OR REPLACE INTO attachment_refs
    SELECT DISTINCT lower(value),new.local_id,1 FROM json_tree(new.data,'$.body') WHERE key='file_id' AND type='text';
END;
CREATE TRIGGER attachment_revoke AFTER UPDATE OF revoked ON messages
WHEN new.revoked=1 AND old.revoked=0 BEGIN
  UPDATE attachment_refs SET live=0 WHERE message_row=old.local_id;
END;
CREATE TRIGGER attachment_delete AFTER DELETE ON messages BEGIN
  UPDATE attachment_refs SET live=0 WHERE message_row=old.local_id;
END;
INSERT OR IGNORE INTO attachment_refs
    SELECT lower(t.value),m.local_id,1 FROM messages m,json_tree(m.data,'$.body') t
    WHERE m.revoked=0 AND instr(m.data,'"file_id"')>0 AND t.key='file_id' AND t.type='text';
PRAGMA user_version=2;
