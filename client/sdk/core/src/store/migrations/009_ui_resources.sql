-- UI icons use the same account-local references and revocation path as images.
DROP TRIGGER attachment_insert;
DROP TRIGGER attachment_confirm;
CREATE TRIGGER attachment_insert AFTER INSERT ON messages
WHEN new.revoked=0 AND (instr(new.data,'"file_id"')>0 OR instr(new.data,'"icon_file_id"')>0) BEGIN
  INSERT OR REPLACE INTO attachment_refs
    SELECT DISTINCT lower(value),new.local_id,1 FROM json_tree(new.data,'$.body')
    WHERE key IN ('file_id','icon_file_id') AND type='text';
END;
CREATE TRIGGER attachment_confirm AFTER UPDATE OF data ON messages
WHEN new.revoked=0 AND old.seq IS NULL AND new.seq IS NOT NULL
 AND (instr(new.data,'"file_id"')>0 OR instr(new.data,'"icon_file_id"')>0) BEGIN
  INSERT OR REPLACE INTO attachment_refs
    SELECT DISTINCT lower(value),new.local_id,1 FROM json_tree(new.data,'$.body')
    WHERE key IN ('file_id','icon_file_id') AND type='text';
END;
INSERT OR IGNORE INTO attachment_refs
    SELECT lower(t.value),m.local_id,1 FROM messages m,json_tree(m.data,'$.body') t
    WHERE m.revoked=0 AND t.key IN ('file_id','icon_file_id') AND t.type='text';
PRAGMA user_version=9;
