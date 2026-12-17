use super::*;

// 只持久化暂存文件的随机标识和表单元数据；原始路径、Blob、凭据均不进消息库。
impl Client {
    pub(crate) async fn post_avatar(&self, path: &str, a: &Value) -> Result {
        let key = uuid(
            self.io("uuid", Value::Null)
                .await?
                .as_str()
                .ok_or("invalid_id")?,
        )?;
        let mut upload = self.stage_attachment(&key, "avatar", a).await?;
        upload["field"] = json!("file");
        upload["name"] = json!("avatar.webp");
        upload["contentType"] = json!("image/webp");
        let result = self.post_file(path, &upload, None).await;
        if let Err(code) = self.discard(&key, true).await {
            self.emit("sync.failed", json!({"code":code}));
        }
        result
    }
    pub(crate) async fn stage_attachment(&self, key: &str, kind: &str, a: &Value) -> Result {
        let limit = match kind {
            "file" => 500,
            "image" => 5,
            "video" => 100,
            "voice" => 1,
            "avatar" => 1,
            _ => return Err("invalid_attachment".into()),
        } * 1024
            * 1024;
        let source = text(a, "source")?;
        let name = a["name"]
            .as_str()
            .filter(|s| !s.is_empty())
            .unwrap_or("attachment");
        if name.chars().count() > 255
            || name
                .chars()
                .any(|ch| ch.is_control() || matches!(ch, '/' | '\\' | '"'))
            || matches!(name, "." | "..")
        {
            return Err("invalid_filename".into());
        }
        let content_type = a["contentType"]
            .as_str()
            .filter(|s| !s.is_empty())
            .unwrap_or("application/octet-stream");
        if content_type.len() > 255
            || !content_type.is_ascii()
            || content_type.chars().any(char::is_control)
        {
            return Err("invalid_content_type".into());
        }
        let mut fields = json!({});
        if kind == "voice" {
            let duration = seq(&a["durationMs"])?;
            if !(1..=60000).contains(&duration) {
                return Err("invalid_duration".into());
            }
            fields["duration_ms"] = json!(duration.to_string());
            if let Some(s) = a["transcript"].as_str() {
                fields["transcript"] = json!(s);
            }
        } else if matches!(kind, "image" | "video") {
            if let Some(s) = a["caption"].as_str() {
                fields["caption"] = json!(s);
                fields["caption_type"] = json!(a["captionType"].as_str().unwrap_or("text"));
            }
        }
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
        Ok(
            json!({"key":key,"name":name,"field":kind,"sizeBytes":size,"contentType":content_type,"fields":fields}),
        )
    }
    pub(crate) async fn post_file(
        &self,
        path: &str,
        upload: &Value,
        send: Option<(&str, u64)>,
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
    pub(super) async fn upload(&self, a: &Value) -> Result {
        if !self.online.get() {
            return Err("offline".into());
        }
        let key = uuid(
            self.io("uuid", Value::Null)
                .await?
                .as_str()
                .ok_or("invalid_id")?,
        )?;
        let upload = self.stage_attachment(&key, "file", a).await?;
        let result = async {
            let data = self.post_file("/temporary-files", &upload, None).await?;
            let fid = id(&data["file"], "id")?;
            let size = seq(&data["file"]["size_bytes"])?;
            if upload["sizeBytes"] != size {
                return Err("size_mismatch".into());
            }
            let _guard = self.files.index.lock().await;
            self.adopt(&fid, &key, size, true).await
        }
        .await;
        if result.is_err() {
            let _ = self.discard(&key, true).await;
        }
        result
    }
    pub(crate) async fn sent_file(&self, upload: &Value, body: &Value) {
        let Some(key) = upload["key"].as_str() else {
            return;
        };
        // 图片可能在服务端转码；未确认字节保持不变时不把源文件伪装成已缓存的下载件。
        if upload["field"] == body["type"]
            && upload["field"] != "image"
            && upload["sizeBytes"] == body["size_bytes"]
        {
            if let (Ok(fid), Ok(size)) = (id(body, "file_id"), seq(&upload["sizeBytes"])) {
                let _guard = self.files.index.lock().await;
                if self.adopt(&fid, key, size, true).await.is_ok() {
                    return;
                }
            }
        }
        let _ = self.discard(key, true).await;
    }
}
