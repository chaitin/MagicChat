use super::*;
impl Client {
    pub(super) async fn fetch_avatar(&self, key: Key, source: &str, request: u64) -> Result {
        let file = uuid(
            self.io("uuid", Value::Null)
                .await?
                .as_str()
                .ok_or("invalid_id")?,
        )?;
        let ticket = self.avatars.queue.borrow_mut().enter(self.priority)?;
        ticket.await.map_err(|_| "closed")?;
        // 下载和缩放共用同一并发配额，处理图片时不占用数据库写锁。
        let prepared = self.prepare_avatar(key, source, request, &file).await;
        self.avatars.queue.borrow_mut().leave(self.priority);
        let result = match prepared {
            Ok((mime, size)) => {
                self.commit_avatar(key, source, request, &file, mime, size)
                    .await
            }
            Err(error) => Err(error),
        };
        if result.is_err() {
            let _ = self.discard(&file, false).await;
            let _ = self.erase_avatars(vec![file]).await;
        }
        result
    }
    async fn prepare_avatar(
        &self,
        key: Key,
        source: &str,
        request: u64,
        file: &str,
    ) -> Result<(String, i64)> {
        if !self.valid_job(key, request) {
            return Err("stale_avatar".into());
        }
        let downloaded = self
            .io(
                "files",
                json!({"action":"avatar","fileId":file,"url":source,"limit":MAX_BYTES}),
            )
            .await?;
        let (mime, size) = identify(&downloaded)?;
        if mime == "image/svg+xml" {
            let text = self
                .io(
                    "files",
                    json!({"action":"avatarText","fileId":file,"sizeBytes":size}),
                )
                .await?;
            let xml = text.as_str().ok_or("invalid_avatar")?;
            if xml.len() as i64 != size || !svg::safe(xml) {
                return Err("invalid_avatar".into());
            }
        } else if downloaded["canResize"] == true
            && mime != "image/gif"
            && self.valid_job(key, request)
        {
            // 原生端仅在转换成功且体积更小时原子替换临时文件；否则原文件仍可提交。
            let reduced = self
                .io(
                    "files",
                    json!({
                        "action":"avatarThumbnail", "fileId":file, "contentType":mime,
                        "sizeBytes":size, "maxEdge":256, "quality":85
                    }),
                )
                .await;
            if let Ok(value) = reduced {
                if let Some(bytes) = value.as_i64().filter(|n| (1..size).contains(n)) {
                    return Ok(("image/webp".into(), bytes));
                }
            }
        }
        Ok((mime, size))
    }

    async fn commit_avatar(
        &self,
        key: Key,
        source: &str,
        request: u64,
        file: &str,
        mime: String,
        size: i64,
    ) -> Result {
        if !self.valid_job(key, request) {
            return Err("stale_avatar".into());
        }
        let info=self.io("files",json!({"action":"commit","source":file,"fileId":file,"staged":false,"sizeBytes":size,"contentType":mime})).await?;
        let _guard = self.writer().await;
        if !self.valid_job(key, request) {
            return Err("stale_avatar".into());
        }
        let entry = Entry {
            file: file.to_owned(),
            source: source.to_owned(),
            size,
            mime,
            checked: self.now.get(),
        };
        let out = entry.result(key, &info)?;
        let insert = sql(
            "INSERT OR REPLACE INTO avatar_cache VALUES(?,?,?,?,?,?,?)",
            json!([
                key.0,
                key.1.blob(),
                source,
                file,
                entry.mime,
                size,
                entry.checked
            ]),
        );
        self.db(vec![insert], true).await?;
        if !self.valid_job(key, request) {
            return Err("stale_avatar".into());
        }
        let obsolete = {
            let mut entries = self.avatars.entries.borrow_mut();
            let mut old = entries
                .insert(key, entry)
                .into_iter()
                .map(|e| e.file)
                .collect::<Vec<_>>();
            let mut bytes = entries.values().map(|e| e.size).sum::<i64>();
            while entries.len() > 1024 || bytes > CACHE_BYTES {
                let Some((&victim, _)) = entries
                    .iter()
                    .filter(|(k, _)| **k != key)
                    .min_by_key(|(_, v)| v.checked)
                else {
                    break;
                };
                let e = entries.remove(&victim).unwrap();
                bytes -= e.size;
                old.push(e.file);
            }
            old
        };
        // 索引提交至发布之间不再等待 I/O。清理失败由下次启动的文件扫描回收。
        if !obsolete.is_empty() {
            let c = self.at(LOW);
            self.spawn(async move {
                if let Err(code) = c.erase_avatars(obsolete).await {
                    c.emit("avatar.error", json!({"code":code}));
                }
            });
        }
        self.notify_avatar(key);
        Ok(out)
    }
}
