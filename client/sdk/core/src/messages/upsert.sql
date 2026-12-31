INSERT INTO messages (
    id, conversation_id, seq, sender_type, sender_id, client_message_id, data, revoked, created
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT DO UPDATE SET
    id = excluded.id,
    seq = excluded.seq,
    data = CASE WHEN excluded.revoked = 1 THEN excluded.data ELSE
        json_patch(
            json_patch(
                CASE WHEN COALESCE(json_extract(messages.data, '$.content_version'), 0) >
                               COALESCE(json_extract(excluded.data, '$.content_version'), 0)
                     THEN json_set(excluded.data,
                            '$.body', json_extract(messages.data, '$.body'),
                            '$.summary', json_extract(messages.data, '$.summary'),
                            '$.content_version', json_extract(messages.data, '$.content_version'))
                     ELSE CASE WHEN json_extract(excluded.data, '$.body.type')='ui'
                          THEN json_patch(excluded.data, json_object('ui_choice_pending', json_extract(messages.data,'$.ui_choice_pending'), 'ui_choice_check', json_extract(messages.data,'$.ui_choice_check'), 'ui_choice_needs_verification', json(CASE WHEN json_extract(messages.data,'$.ui_choice_needs_verification')=1 THEN 'true' ELSE 'false' END)))
                          ELSE excluded.data END END,
                CASE WHEN json_extract(messages.data, '$.reaction_version') >
                          COALESCE(json_extract(excluded.data, '$.reaction_version'), -1)
                     THEN json_object('reaction_version', json_extract(messages.data, '$.reaction_version'),
                                      'reactions', json_extract(messages.data, '$.reactions'))
                     ELSE '{}' END
            ),
            CASE WHEN json_extract(excluded.data, '$.body.type') = 'ui' AND
                      json_extract(messages.data, '$.verified_my_choice_version') IS NOT NULL AND
                      json_extract(messages.data, '$.verified_my_choice_version') >= COALESCE(json_extract(excluded.data, '$.verified_my_choice_version'), -1)
                 THEN json_object('choice', json_extract(messages.data, '$.choice'), 'verified_my_choice_version', json_extract(messages.data, '$.verified_my_choice_version'), 'required_my_choice_version', json_extract(messages.data, '$.required_my_choice_version'), 'ui_choice_check', json_extract(messages.data,'$.ui_choice_check'), 'ui_choice_needs_verification', json(CASE WHEN json_extract(messages.data,'$.ui_choice_needs_verification')=1 THEN 'true' ELSE 'false' END))
                 WHEN json_extract(messages.data, '$.choice.response_count') >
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
