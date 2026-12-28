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
    pub(crate) async fn attachment_usage(&self) -> Result {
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
        Ok(attachments)
    }

    pub(crate) async fn clear_cached_attachments(&self) -> Result<(usize, usize)> {
        let _guard = self.files.index.lock().await;
        let rows = self
            .rows(
                "SELECT file_id FROM attachments ORDER BY last_accessed_at",
                json!([]),
            )
            .await?;
        let mut removed = 0;
        for chunk in rows.chunks(200) {
            let ids = chunk
                .iter()
                .map(|row| id(row, "file_id"))
                .collect::<Result<Vec<_>>>()?;
            removed += self.evict(&ids).await?;
        }
        Ok((removed, rows.len() - removed))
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
