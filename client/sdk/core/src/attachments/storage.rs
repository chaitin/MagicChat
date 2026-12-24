use super::*;

// 从缓存索引出发，每个文件只算一次。多次引用取最近一条有效的直接引用，
// 仅合并记录内引用、临时上传及无法归类的文件单列，不根据文件名猜测类型。
const CACHE_ROWS: &str = "SELECT a.file_id, a.size_bytes,
    coalesce((SELECT m.body_type FROM attachment_refs r
              JOIN messages m ON m.local_id=r.message_row
              WHERE r.file_id=a.file_id AND r.live=1 AND m.revoked=0 AND m.status=0
                AND m.body_type IN ('image','video','voice','file')
                AND lower(json_extract(m.data,'$.body.file_id'))=a.file_id
              ORDER BY r.message_row DESC LIMIT 1), 'other') AS kind
    FROM attachments a";

const KINDS: [&str; 5] = ["image", "video", "voice", "file", "other"];

impl Client {
    pub(crate) async fn storage_usage(&self, request: u64) -> Result {
        // 对已确认消息的 JSON 字节估算，不含数据库页、索引、WAL、草稿或待发数据。
        // 分批释放数据库许可；只跨桥传输聚合数值，不传消息正文。
        let mut before = 9_007_199_254_740_991_i64;
        let (mut count, mut bytes) = (0_i64, 0_i64);
        loop {
            if !self.active.borrow().contains(&request) {
                return Err("cancelled".into());
            }
            let rows = self.rows(
                "SELECT min(local_id) AS oldest,count(*) AS n,coalesce(sum(bytes),0) AS size FROM (
                    SELECT local_id,length(CAST(data AS BLOB)) AS bytes FROM messages
                    WHERE local_id<=? AND status=0 AND seq IS NOT NULL
                    ORDER BY local_id DESC LIMIT 1024)",
                json!([before]),
            ).await?;
            let n = seq(&rows[0]["n"])?;
            count += n;
            bytes += seq(&rows[0]["size"])?;
            if n < 1024 {
                break;
            }
            before = seq(&rows[0]["oldest"])? - 1;
        }
        self.reconcile_cache().await?;
        let rows = self.rows(
            &format!("SELECT kind,count(*) AS n,sum(size_bytes) AS size FROM ({CACHE_ROWS}) GROUP BY kind"),
            json!([]),
        ).await?;
        let mut attachments = json!({});
        for kind in KINDS {
            attachments[kind] = json!({"count":0,"sizeBytes":0});
        }
        for row in rows {
            let kind = text(&row, "kind")?;
            attachments[kind] = json!({"count":seq(&row["n"])?,"sizeBytes":seq(&row["size"])?});
        }
        let avatars = self.avatars("avatars.usage", &Value::Null, request).await?;
        Ok(
            json!({"history":{"count":count,"sizeBytes":bytes},"attachments":attachments,"avatars":avatars}),
        )
    }

    pub(crate) async fn clear_attachment_kind(&self, args: &Value) -> Result {
        let kind = text(args, "kind")?;
        if !KINDS.contains(&kind.as_str()) {
            return Err("invalid_kind".into());
        }
        let query = format!("SELECT file_id FROM ({CACHE_ROWS}) WHERE kind=? AND file_id>? ORDER BY file_id LIMIT 200");
        let mut after = String::new();
        let (mut removed, mut skipped) = (0, 0);
        loop {
            let _guard = self.files.index.lock().await;
            let rows = self.rows(&query, json!([kind, after])).await?;
            let ids = rows
                .iter()
                .map(|r| id(r, "file_id"))
                .collect::<Result<Vec<_>>>()?;
            let Some(last) = ids.last() else { break };
            // 与全量清理共用保护规则。即便整批均在使用，也要按最后检查的键前进。
            let n = self.evict(&ids).await?;
            removed += n;
            skipped += ids.len() - n;
            if ids.len() < 200 {
                break;
            }
            after.clone_from(last);
        }
        Ok(json!({"removed":removed,"skipped":skipped}))
    }
}
