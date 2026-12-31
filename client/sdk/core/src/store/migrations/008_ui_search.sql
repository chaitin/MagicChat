-- Follow only public forward-item bodies; never walk choice answers or IDs.
DROP TRIGGER messages_search_insert;
DROP TRIGGER messages_search_update;
DROP VIEW IF EXISTS message_search_projection;
CREATE VIEW message_search_projection AS
SELECT local_id,
  CASE WHEN status=0 AND revoked=0 THEN lower(trim(
    CASE WHEN json_extract(data,'$.body.type') IN ('ui','forward_bundle')
    THEN coalesce((
      WITH RECURSIVE bodies(body,depth,position) AS (
        SELECT json_extract(data,'$.body'),0,''
        UNION ALL
        SELECT json_extract(item.value,'$.body'),parent.depth+1,
               parent.position || '/' || printf('%06d',item.key)
        FROM bodies AS parent,
             json_each(CASE WHEN json_extract(parent.body,'$.type')='forward_bundle'
                            THEN json_extract(parent.body,'$.items') ELSE '[]' END) AS item
        WHERE parent.depth<5 AND item.type='object'
      )
      SELECT group_concat(public_text,' ') FROM (
        SELECT CASE
          WHEN json_extract(body,'$.type')='ui' THEN
            CASE WHEN json_extract(body,'$.version')=1 AND json_type(body,'$.blocks')='array'
            THEN coalesce((
              SELECT group_concat(
                CASE WHEN block.type='object' THEN
                  CASE json_extract(block.value,'$.type')
                    WHEN 'text' THEN json_extract(block.value,'$.text')
                    WHEN 'markdown' THEN json_extract(block.value,'$.text')
                    WHEN 'image' THEN json_extract(block.value,'$.alt')
                    WHEN 'link' THEN coalesce(json_extract(block.value,'$.title'),'') || ' ' || coalesce(json_extract(block.value,'$.url'),'')
                    WHEN 'button' THEN coalesce(json_extract(block.value,'$.title'),'') || ' ' || coalesce(json_extract(block.value,'$.url'),'')
                    WHEN 'choice' THEN coalesce(json_extract(block.value,'$.title'),'') || ' ' || coalesce((
                      SELECT group_concat(CASE WHEN option.type='object' THEN json_extract(option.value,'$.label') END,' ')
                      FROM json_each(block.value,'$.options') AS option
                    ),'')
                  END
                END, ' ')
              FROM json_each(body,'$.blocks') AS top,
                   json_each(CASE
                     WHEN top.type<>'object' THEN '[]'
                     WHEN json_extract(top.value,'$.type')='row' AND json_type(top.value,'$.items')='array'
                       THEN json_extract(top.value,'$.items')
                     ELSE json_array(json(top.value))
                   END) AS block
            ),'') END
          ELSE coalesce(json_extract(body,'$.content'),'') || ' ' || coalesce(json_extract(body,'$.name'),'') || ' ' ||
               coalesce(json_extract(body,'$.caption'),'') || ' ' || coalesce(json_extract(body,'$.transcript'),'') || ' ' || coalesce(json_extract(body,'$.title'),'')
          END AS public_text
        FROM bodies WHERE json_extract(body,'$.type')<>'forward_bundle'
        ORDER BY position
      )
    ),'')
    ELSE coalesce(json_extract(data,'$.body.content'),'') || ' ' || coalesce(json_extract(data,'$.body.name'),'') || ' ' ||
         coalesce(json_extract(data,'$.body.caption'),'') || ' ' || coalesce(json_extract(data,'$.body.transcript'),'') || ' ' || coalesce(json_extract(data,'$.body.title'),'')
    END
  )) END AS search_text,
  CASE WHEN status=0 AND revoked=0 THEN json_extract(data,'$.body.type') END AS body_type,
  coalesce(cast(round((julianday(json_extract(data,'$.created_at'))-2440587.5)*86400000) AS INTEGER),created) AS sent_ms
FROM messages;


CREATE TRIGGER messages_search_insert AFTER INSERT ON messages BEGIN
  UPDATE messages SET (search_text,body_type,sent_ms)=(
    SELECT search_text,body_type,sent_ms FROM message_search_projection WHERE local_id=NEW.local_id
  ) WHERE local_id=NEW.local_id;
END;
CREATE TRIGGER messages_search_update AFTER UPDATE OF data,status,revoked ON messages BEGIN
  UPDATE messages SET (search_text,body_type,sent_ms)=(
    SELECT search_text,body_type,sent_ms FROM message_search_projection WHERE local_id=NEW.local_id
  ) WHERE local_id=NEW.local_id;
END;
UPDATE messages SET status=status WHERE status=0;
PRAGMA user_version=8;
