//! 共享文件传输；资源的授权、过期和缩放策略由各业务模块决定。
use super::*;
use store::sql;

impl Client {
    pub(crate) async fn new_file_key(&self) -> Result<String> {
        uuid(
            self.io("uuid", Value::Null)
                .await?
                .as_str()
                .ok_or("invalid_id")?,
        )
    }
    pub(crate) async fn stage_file(&self, key: &str, source: &str, limit: i64) -> Result<i64> {
        let size = self
            .io(
                "files",
                json!({"action":"stage","fileId":key,"source":source,"limit":limit}),
            )
            .await;
        let size = match size.and_then(|n| seq(&n)) {
            Ok(n) if n > 0 && n <= limit => n,
            bad => {
                let _ = self.discard(key, true).await;
                return Err(bad.err().unwrap_or_else(|| "invalid_size".into()));
            }
        };
        Ok(size)
    }
    pub(crate) async fn post_file(
        &self,
        path: &str,
        upload: &Value,
        send: Option<(&str, u64, i64)>,
    ) -> Result {
        let ticket = self.files.uploads.borrow_mut().enter(self.priority)?;
        ticket.await.map_err(|_| "closed")?;
        let result = self
            .http_request(
                json!({"path":path,"method":"POST","upload":upload}),
                self.priority,
                send,
            )
            .await;
        self.files.uploads.borrow_mut().leave(self.priority);
        result
    }
    pub(crate) async fn discard(&self, key: &str, staged: bool) -> Result {
        self.io(
            "files",
            json!({"action":"discard","fileId":key,"staged":staged}),
        )
        .await
    }
    // 沿用宿主现有的公开图片下载动作。只取原图和文件头，缩略另有独立动作。
    pub(crate) async fn download_public_image(&self, key: &str, url: &str, limit: i64) -> Result {
        if !self.online.get() {
            return Err("offline".into());
        }
        self.io(
            "files",
            json!({"action":"avatar","fileId":key,"url":url,"limit":limit}),
        )
        .await
    }
    // 只恢复 SQLite 已提交的文件。进程被杀后遗留的临时文件和未提交副本不算缓存。
    pub(crate) async fn recover_files(&self) -> Result<()> {
        let rows=self.db(vec![
            sql("SELECT file_id AS id FROM attachments UNION ALL SELECT file_id AS id FROM avatar_cache UNION ALL SELECT file_id AS id FROM sticker_cache", json!([])),
            sql("SELECT client_message_id AS id FROM messages WHERE seq IS NULL AND json_type(data,'$.attachment')='object'
                 UNION ALL SELECT json_extract(data,'$.attachment.prepared.key') AS id FROM messages
                 WHERE seq IS NULL AND json_type(data,'$.attachment.prepared.key')='text'",json!([]))
        ], false).await?;
        let keys = |index: usize| -> Result<Vec<String>> {
            array(&rows[index])?
                .iter()
                .map(|row| id(row, "id"))
                .collect()
        };
        self.io(
            "files",
            json!({"action":"sweep","uploads":keys(1)?,"cached":keys(0)?}),
        )
        .await?;
        self.release_denied().await
    }
}
