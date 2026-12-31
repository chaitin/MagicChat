use super::*;

pub(crate) fn blob(id: &str) -> Value {
    json!({"uuid":id})
}
pub(crate) fn sql(query: &str, args: Value) -> Value {
    Value::Array(vec![Value::String(query.to_owned()), args])
}
pub(crate) fn decode(row: &Value) -> Result {
    serde_json::from_str(row["data"].as_str().ok_or("bad_row")?).map_err(|_| "bad_row".to_owned())
}

impl Client {
    pub(crate) async fn init_db(&self) -> Result<()> {
        // 保留 init 帧既有字段名，原生和 JS 宿主按同一顺序执行迁移。
        let scripts = json!({
            "schema":include_str!("store/migrations/001_base.sql"),
            "attachments":include_str!("store/migrations/002_attachments.sql"),
            "contacts":include_str!("store/migrations/003_contacts.sql"),
            "p0":include_str!("store/migrations/004_read_and_search.sql"),
            "avatars":include_str!("store/migrations/005_avatars.sql"),
            "stickers":include_str!("store/migrations/006_stickers.sql"),
            "stickerVariants":include_str!("store/migrations/007_sticker_variants.sql"),
            "uiSearch":include_str!("store/migrations/008_ui_search.sql"),
            "uiResources":include_str!("store/migrations/009_ui_resources.sql"),
            "version":9
        });
        let capabilities = self.io("init", scripts).await?;
        self.set_platform(&capabilities["device"]);
        if self.migration.get() {
            self.check_migration_target().await?;
        } else if capabilities["files"] == true {
            self.recover_files().await?;
        }
        Ok(())
    }
    pub(crate) async fn db(&self, statements: Vec<Value>, write: bool) -> Result {
        let _permit = self.db_io.acquire(self.priority).await;
        if write {
            self.window.take();
        }
        let mut batch = json!({"write":write});
        batch["statements"] = Value::Array(statements);
        let result = self.io("db", batch).await;
        if write {
            self.window.take();
        }
        result
    }
    pub(crate) async fn rows(&self, query: &str, args: Value) -> Result<Vec<Value>> {
        let mut result = self.db(vec![sql(query, args)], false).await?;
        match result[0].take() {
            Value::Array(rows) => Ok(rows),
            _ => Err("bad_response".into()),
        }
    }
}
