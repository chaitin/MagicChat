INSERT INTO messages (
    id, conversation_id, seq, sender_type, sender_id, client_message_id, data, revoked, created
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT DO UPDATE SET
    id = excluded.id,
    seq = excluded.seq,
    data = CASE WHEN excluded.revoked = 1 THEN excluded.data ELSE
        json_patch(
            json_patch(excluded.data,
                CASE WHEN json_extract(messages.data, '$.reaction_version') >
                          COALESCE(json_extract(excluded.data, '$.reaction_version'), -1)
                     THEN json_object('reaction_version', json_extract(messages.data, '$.reaction_version'),
                                      'reactions', json_extract(messages.data, '$.reactions'))
                     ELSE '{}' END
            ),
            CASE WHEN json_extract(messages.data, '$.choice.response_count') >
                      COALESCE(json_extract(excluded.data, '$.choice.response_count'), -1)
                 THEN json_object('choice', json_extract(messages.data, '$.choice'))
                 ELSE '{}' END
        ) END,
    revoked = excluded.revoked,
    status = 0, next_retry = NULL, error = NULL
WHERE messages.conversation_id = excluded.conversation_id
  AND (messages.id IS NULL OR messages.id = excluded.id)
  AND (messages.id IS NULL OR (messages.revoked = 0 AND (? OR excluded.revoked = 1)))
RETURNING local_id
