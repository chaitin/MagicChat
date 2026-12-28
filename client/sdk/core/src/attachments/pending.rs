use super::*;

// 确认会移动或删除 .upload；预览使用独立句柄，绝不暴露原上传路径。
pub(super) struct Preview {
    key: String,
    cid: String,
    generation: u64,
    value: Value,
    leases: HashSet<u64>,
}
impl Client {
    pub(super) async fn pending_preview(&self, a: &Value, release: bool) -> Result {
        let local = seq(&a["localId"])?;
        let lease = a["lease"].as_u64().ok_or("invalid_lease")?;
        let mut previews = self.files.previews.lock().await;
        if release {
            if let Some(entry) = previews.get_mut(&local) {
                entry.leases.remove(&lease);
                if entry.leases.is_empty() {
                    self.io("files", json!({"action":"remove","ids":[entry.key]}))
                        .await?;
                    previews.remove(&local);
                }
            }
            return Ok(Value::Null);
        }
        let generation = self.conversations.borrow().generation;
        let rows = self.rows(
            "SELECT data,client_message_id FROM messages WHERE local_id=? AND status IN (1,2,3) AND seq IS NULL AND revoked=0",
            json!([local]),
        ).await?;
        let row = rows.first().ok_or("attachment_unavailable")?;
        let data = store::decode(row)?;
        let cid = id(&data, "conversation_id")?;
        self.check_send_access(&cid, generation)?;
        let upload = &data["attachment"];
        if !upload.is_object() || upload["key"] != row["client_message_id"] {
            return Err("attachment_unavailable".into());
        }
        if let Some(entry) = previews.get_mut(&local) {
            entry.leases.insert(lease);
            return Ok(entry.value.clone());
        }
        let source = id(upload, "key")?;
        let size = seq(&upload["sizeBytes"])?;
        let key = self.new_file_key().await?;
        let info = self
            .io(
                "files",
                json!({"action":"preview", "fileId":key, "source":source,
            "sizeBytes":size,"contentType":upload["contentType"]}),
            )
            .await?;
        let uri = self.check_send_access(&cid, generation).and_then(|_| {
            if info["sizeBytes"] != size {
                return Err("size_mismatch".into());
            }
            text(&info, "localUri")
        });
        let Ok(uri) = uri else {
            let _ = self
                .io("files", json!({"action":"remove","ids":[key]}))
                .await;
            return Err("attachment_unavailable".into());
        };
        let value = json!({"localId":local,"sizeBytes":size,"contentType":upload["contentType"],"localUri":uri});
        previews.insert(
            local,
            Preview {
                key,
                cid,
                generation,
                value: value.clone(),
                leases: HashSet::from([lease]),
            },
        );
        Ok(value)
    }
    pub(super) async fn invalidate_previews(&self) -> Result<()> {
        let mut previews = self.files.previews.lock().await;
        if previews.is_empty() {
            return Ok(());
        }
        let locals = previews.keys().copied().collect::<Vec<_>>();
        let visible = self.rows("SELECT local_id FROM messages WHERE revoked=0 AND local_id IN (SELECT value FROM json_each(?))", json!([json!(locals).to_string()])).await?;
        let mut keys = Vec::new();
        previews.retain(|local, entry| {
            let valid = !self
                .conversations
                .borrow()
                .revoked_since(&entry.cid, entry.generation)
                && visible.iter().any(|row| row["local_id"] == *local);
            if !valid {
                keys.push(entry.key.clone());
            }
            valid
        });
        if !keys.is_empty() {
            self.io("files", json!({"action":"remove","ids":keys}))
                .await?;
        }
        Ok(())
    }
}
