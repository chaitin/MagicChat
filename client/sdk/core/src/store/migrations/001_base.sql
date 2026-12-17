CREATE TABLE users (id BLOB PRIMARY KEY, version INTEGER NOT NULL, data TEXT NOT NULL, fetched_at INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE apps (id BLOB PRIMARY KEY, version INTEGER NOT NULL, data TEXT NOT NULL, fetched_at INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE groups (id BLOB PRIMARY KEY, version INTEGER NOT NULL, data TEXT NOT NULL, fetched_at INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE group_members (
  group_id BLOB NOT NULL, member_type TEXT NOT NULL, member_id BLOB NOT NULL, role TEXT NOT NULL,
  PRIMARY KEY(group_id, member_type, member_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS drafts (
  conversation_id BLOB PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE conversations (id BLOB PRIMARY KEY, data TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE topics (id BLOB PRIMARY KEY, parent_id BLOB NOT NULL, source_id BLOB NOT NULL, source_seq INTEGER NOT NULL) WITHOUT ROWID;
CREATE INDEX topics_parent ON topics(parent_id);
CREATE TABLE conversation_sync (id BLOB PRIMARY KEY, base INTEGER NOT NULL, msg INTEGER NOT NULL, event INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID;
CREATE TABLE message_ranges (id BLOB NOT NULL, start_seq INTEGER NOT NULL, end_seq INTEGER NOT NULL,
  PRIMARY KEY (id,start_seq), CHECK (start_seq>0 AND end_seq>=start_seq)) WITHOUT ROWID;
CREATE TABLE messages (
  local_id INTEGER PRIMARY KEY AUTOINCREMENT,
  id BLOB UNIQUE, conversation_id BLOB NOT NULL, seq INTEGER,
  sender_type TEXT NOT NULL, sender_id BLOB, client_message_id TEXT,
  data TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0,
  status INTEGER NOT NULL DEFAULT 0, retries INTEGER NOT NULL DEFAULT 0,
  next_retry INTEGER, error TEXT, created INTEGER NOT NULL,
  UNIQUE(conversation_id,seq), CHECK (seq IS NULL OR seq>0)
);
CREATE UNIQUE INDEX message_idempotency ON messages(conversation_id,sender_type,sender_id,client_message_id) WHERE client_message_id IS NOT NULL;
CREATE INDEX pending ON messages(next_retry,local_id) WHERE status IN (1,2);
PRAGMA user_version=1;
