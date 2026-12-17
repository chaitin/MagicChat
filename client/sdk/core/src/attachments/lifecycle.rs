use super::*;
use futures::future::join_all;

impl Client {
    pub(super) fn remember_touch(&self, key: &str) {
        let mut recent = self.files.last_touch.borrow_mut();
        if recent.len() >= 4096 {
            recent.clear();
        }
        recent.insert(key.to_owned(), self.now.get());
    }
    // 只恢复 SQLite 已提交的文件。进程被杀后遗留的临时文件和未提交副本不算缓存。
    pub(crate) async fn recover_files(&self) -> Result<()> {
        let rows=self.db(vec![
            sql("SELECT file_id AS id FROM attachments UNION ALL SELECT file_id AS id FROM avatar_cache", json!([])),
            sql("SELECT client_message_id AS id FROM messages WHERE seq IS NULL AND json_type(data,'$.attachment')='object'",json!([]))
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
    pub(crate) async fn release_denied(&self) -> Result<()> {
        let _guard = self.files.index.lock().await;
        let rows = self
            .rows(
                "SELECT a.file_id FROM attachments a
             WHERE (SELECT max(live) FROM attachment_refs r WHERE r.file_id=a.file_id)=0",
                json!([]),
            )
            .await?;
        let ids = rows
            .iter()
            .map(|row| id(row, "file_id"))
            .collect::<Result<Vec<_>>>()?;
        for chunk in ids.chunks(200) {
            self.remove_files(chunk).await?;
            for key in chunk {
                self.files.retained.borrow_mut().remove(key);
                self.publish_file(json!({"fileId":key,"status":"expired","downloadedBytes":0,"error":"attachment_unavailable"}));
            }
        }
        Ok(())
    }
    pub(crate) fn invalidate_files(&self) {
        let c = self.clone();
        self.spawn(async move {
            if let Err(code) = c.release_denied().await {
                c.emit("attachment.error", json!({"code":code}));
            }
        })
    }
    pub(super) async fn reconcile_cache(&self) -> Result<()> {
        let rows = self
            .rows("SELECT file_id FROM attachments", json!([]))
            .await?;
        for chunk in rows.chunks(200) {
            let ids = chunk
                .iter()
                .map(|row| id(row, "file_id"))
                .collect::<Result<Vec<_>>>()?;
            self.local_files(&ids, false).await?;
        }
        Ok(())
    }
    pub(super) fn schedule_trim(&self, keep: &str) {
        if self.files.trimming.replace(true) {
            return;
        }
        let c = self.at(LOW);
        let keep = keep.to_owned();
        self.spawn(async move {
            if let Err(code) = c.trim(&keep).await {
                c.emit("attachment.error", json!({"code":code}));
            }
            c.files.trimming.set(false);
        });
    }
    async fn trim(&self, keep: &str) -> Result<()> {
        let usage = self
            .rows(
                "SELECT coalesce(sum(size_bytes),0) AS total FROM attachments",
                json!([]),
            )
            .await?;
        let mut excess = seq(&usage[0]["total"])? - self.files.budget.get();
        if excess <= 0 || !self.online.get() {
            return Ok(());
        }
        // 服务端附件有保留期，自动淘汰前先确认还能重新下载；不在索引锁内等待网络。
        let rows=self.rows("SELECT file_id,size_bytes FROM attachments WHERE file_id<>? ORDER BY last_accessed_at",json!([keep])).await?;
        for batch in rows.chunks(100) {
            if excess <= 0 || !self.online.get() {
                break;
            }
            let keys = batch
                .iter()
                .map(|v| id(v, "file_id"))
                .collect::<Result<Vec<_>>>()?;
            let checks = join_all(keys.iter().map(|key| self.resolve_url(key))).await;
            let _guard = self.files.index.lock().await;
            let mut victims = vec![];
            for ((key, check), row) in keys.iter().zip(checks).zip(batch) {
                if excess <= 0 {
                    break;
                }
                if check.is_ok()
                    && !self.files.retained.borrow().contains_key(key)
                    && !self.files.jobs.borrow().contains_key(key)
                {
                    excess -= seq(&row["size_bytes"])?;
                    victims.push(key.clone());
                }
            }
            if !victims.is_empty() {
                self.evict(&victims).await?;
            }
        }
        Ok(())
    }
    pub(crate) fn stop_transfers(&self) {
        let keys = self.files.jobs.borrow().keys().cloned().collect::<Vec<_>>();
        for key in keys {
            let c = self.clone();
            self.spawn(async move {
                let _ = c.cancel_file(&key).await;
            });
        }
    }
}
