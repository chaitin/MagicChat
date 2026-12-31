-- +goose Up
-- A document card sent by a project member grants access to that document to
-- recipients who can still see the message. Existing shares work immediately;
-- revoking/deleting the card or leaving the conversation removes this access.
CREATE VIEW document_message_access AS
SELECT d.id AS document_id, cm.member_id AS user_id
FROM documents d
JOIN projects p ON p.id = d.project_id AND p.deleted_at IS NULL
JOIN messages m ON m.body ->> 'url' = '/documents/' || d.document_type || '/' || CAST(d.id AS text)
JOIN conversations c ON c.id = m.conversation_id
LEFT JOIN conversation_topics ct ON ct.conversation_id = c.id
JOIN conversations scope ON scope.id = CASE WHEN c.kind = 'topic' THEN ct.parent_conversation_id ELSE c.id END
JOIN conversation_members cm ON cm.conversation_id = scope.id
WHERE d.deleted_at IS NULL AND d.kind = 'document'
  AND m.body ->> 'type' = 'card'
  AND m.sender_type = 'user'
  AND m.deleted_at IS NULL AND m.revoked_at IS NULL
  AND c.status = 'active' AND scope.status = 'active'
  AND scope.kind IN ('group', 'direct')
  AND cm.member_type = 'user' AND cm.left_at IS NULL
  AND (
    (c.kind <> 'topic' AND m.seq >= CASE WHEN cm.history_visible_from_seq < 1 THEN 1 ELSE cm.history_visible_from_seq END)
    OR (c.kind = 'topic'
      AND ct.source_message_seq >= CASE WHEN cm.history_visible_from_seq < 1 THEN 1 ELSE cm.history_visible_from_seq END
      AND m.seq >= COALESCE((SELECT CASE WHEN tp.history_visible_from_seq < 1 THEN 1 ELSE tp.history_visible_from_seq END
        FROM conversation_topic_participants tp
        WHERE tp.conversation_id = c.id AND tp.participant_type = 'user' AND tp.participant_id = cm.member_id), 1))
  )
  AND (m.sender_id = p.owner_user_id OR EXISTS (
    SELECT 1 FROM project_groups pg
    JOIN conversations pc ON pc.id = pg.conversation_id
    JOIN conversation_members pm ON pm.conversation_id = pc.id
    WHERE pg.project_id = p.id AND pc.kind = 'group' AND pc.status = 'active'
      AND pm.member_type = 'user' AND pm.member_id = m.sender_id AND pm.left_at IS NULL
  ));

CREATE INDEX messages_document_card_url_index ON messages ((body ->> 'url'))
  WHERE body ->> 'type' = 'card' AND sender_type = 'user' AND deleted_at IS NULL AND revoked_at IS NULL;

-- +goose Down
DROP INDEX IF EXISTS messages_document_card_url_index;
DROP VIEW IF EXISTS document_message_access;
