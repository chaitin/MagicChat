use super::*;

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
        let attachments = self.attachment_usage().await?;
        let avatars = self.avatars("avatars.usage", &Value::Null, request).await?;
        let stickers = self.sticker_usage().await?;
        Ok(
            json!({"history":{"count":count,"sizeBytes":bytes},"attachments":attachments,"avatars":avatars,"stickers":stickers}),
        )
    }

    pub(crate) async fn clear_cache(&self) -> Result {
        let (files, held) = self.clear_cached_attachments().await?;
        let (avatars, busy) = self.clear_idle_avatars().await?;
        let stickers = self.clear_stickers().await?;
        let removed = files + avatars + seq(&stickers["removed"])? as usize;
        let skipped = held + busy + seq(&stickers["skipped"])? as usize;
        Ok(json!({"removed":removed,"skipped":skipped}))
    }
}
