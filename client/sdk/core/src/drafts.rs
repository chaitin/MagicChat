use super::*;
use store::{blob, decode, sql};
impl Client {
    pub(crate) async fn draft(&self, op: &str, a: &Value) -> Result {
        if op == "drafts.list" {
            let rows = self
                .rows("SELECT conversation_id,data FROM drafts", json!([]))
                .await?;
            let mut drafts = json!({});
            for row in rows {
                drafts[id(&row, "conversation_id")?] = decode(&row)?;
            }
            return Ok(drafts);
        }
        let cid = id(a, "conversationId")?;
        let key = blob(&cid);
        if op == "drafts.get" {
            let rows = self
                .rows(
                    "SELECT data FROM drafts WHERE conversation_id=?",
                    json!([key]),
                )
                .await?;
            return rows.first().map(decode).unwrap_or(Ok(Value::Null));
        }
        let _guard = self.writer().await;
        let statement = if op == "drafts.clear" {
            sql("DELETE FROM drafts WHERE conversation_id=?", json!([key]))
        } else {
            if !a["body"].is_object() {
                return Err("invalid_body".into());
            }
            sql(
                "INSERT OR REPLACE INTO drafts VALUES (?,?,?)",
                json!([key, a["body"].to_string(), self.now.get()]),
            )
        };
        self.db(vec![statement], true).await?;
        self.emit("draft.changed", json!({"conversationId":cid}));
        Ok(Value::Null)
    }
}
