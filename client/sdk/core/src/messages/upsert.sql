INSERT INTO messages (
    id, conversation_id, seq, sender_type, sender_id, client_message_id, data, revoked, created
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT DO UPDATE SET
    id = excluded.id,
    seq = excluded.seq,
    data = CASE WHEN excluded.revoked = 1 THEN excluded.data ELSE
        json_patch(
            json_patch(
                CASE WHEN json_extract(messages.data, '$.body.type') = 'card'
                           AND json_extract(excluded.data, '$.body.type') = 'card'
                           AND json_extract(messages.data, '$.body.rtc.session_id') =
                               json_extract(excluded.data, '$.body.rtc.session_id')
                           AND (json_extract(messages.data, '$.body.rtc.version') >
                                json_extract(excluded.data, '$.body.rtc.version')
                                OR (json_extract(messages.data, '$.body.rtc.purpose') = 'session_ended'
                                    AND json_extract(excluded.data, '$.body.rtc.purpose') <> 'session_ended'))
                     THEN json_set(excluded.data, '$.body', json_extract(messages.data, '$.body'))
                     ELSE excluded.data END,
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
