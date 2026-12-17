-- v4：已读任务和会话共用生命周期，检索列只由已确认、未撤回的正文派生。
ALTER TABLE conversations ADD COLUMN pending_read_seq INTEGER;
ALTER TABLE messages ADD COLUMN search_text TEXT;
ALTER TABLE messages ADD COLUMN body_type TEXT;
ALTER TABLE messages ADD COLUMN sent_ms INTEGER;
CREATE TRIGGER messages_search_insert AFTER INSERT ON messages BEGIN
  UPDATE messages SET
    search_text=CASE WHEN NEW.status=0 AND NEW.revoked=0 THEN lower(trim(
      coalesce(json_extract(NEW.data,'$.body.content'),'') || ' ' || coalesce(json_extract(NEW.data,'$.body.name'),'') || ' ' ||
      coalesce(json_extract(NEW.data,'$.body.caption'),'') || ' ' || coalesce(json_extract(NEW.data,'$.body.transcript'),'') || ' ' || coalesce(json_extract(NEW.data,'$.body.title'),'')
    )) END,
    body_type=CASE WHEN NEW.status=0 AND NEW.revoked=0 THEN json_extract(NEW.data,'$.body.type') END,
    sent_ms=coalesce(cast(round((julianday(json_extract(NEW.data,'$.created_at'))-2440587.5)*86400000) AS INTEGER),NEW.created)
  WHERE local_id=NEW.local_id;
END;
CREATE TRIGGER messages_search_update AFTER UPDATE OF data,status,revoked ON messages BEGIN
  UPDATE messages SET
    search_text=CASE WHEN NEW.status=0 AND NEW.revoked=0 THEN lower(trim(
      coalesce(json_extract(NEW.data,'$.body.content'),'') || ' ' || coalesce(json_extract(NEW.data,'$.body.name'),'') || ' ' ||
      coalesce(json_extract(NEW.data,'$.body.caption'),'') || ' ' || coalesce(json_extract(NEW.data,'$.body.transcript'),'') || ' ' || coalesce(json_extract(NEW.data,'$.body.title'),'')
    )) END,
    body_type=CASE WHEN NEW.status=0 AND NEW.revoked=0 THEN json_extract(NEW.data,'$.body.type') END,
    sent_ms=coalesce(cast(round((julianday(json_extract(NEW.data,'$.created_at'))-2440587.5)*86400000) AS INTEGER),NEW.created)
  WHERE local_id=NEW.local_id;
END;
UPDATE messages SET status=status WHERE status=0;
CREATE INDEX messages_search_time ON messages(sent_ms DESC,local_id DESC) WHERE status=0 AND revoked=0;
CREATE INDEX messages_conversation_time ON messages(conversation_id,sent_ms DESC,local_id DESC) WHERE status=0 AND revoked=0;
CREATE INDEX messages_files ON messages(conversation_id,body_type,sent_ms DESC,local_id DESC) WHERE status=0 AND revoked=0;
PRAGMA user_version=4;
