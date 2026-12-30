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
        if op == "drafts.snapshot" {
            let rows = self
                .rows(
                    "SELECT data, updated_at FROM drafts WHERE conversation_id=?",
                    json!([key]),
                )
                .await?;
            return match rows.first() {
                Some(row) => Ok(json!({"body":decode(row)?,"revision":seq(&row["updated_at"])?})),
                None => Ok(Value::Null),
            };
        }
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
        let value = &a["body"];
        // 提交期间冻结正文版本，后续输入只修改 following。若入队事务抢先完成，
        // 只允许接着修改它刚提升的那份草稿，绝不把已消费的核对标记写回来。
        if let Some(expected) = a.get("expectedRevision") {
            let expected = seq(expected)?;
            let rows = self
                .rows(
                    "SELECT data,updated_at FROM drafts WHERE conversation_id=?",
                    json!([key]),
                )
                .await?;
            let current = rows
                .first()
                .map(|r| seq(&r["updated_at"]))
                .transpose()?
                .unwrap_or(0);
            if let Some(previous) = a.get("previousFollowing") {
                let mut stored = rows.first().map(decode).transpose()?.unwrap_or(Value::Null);
                if expected > 0 && current == expected && stored["review"] == "text" {
                    if value.is_null() {
                        stored.as_object_mut().unwrap().remove("following");
                    } else if value.is_object() {
                        stored["following"] = value.clone();
                    } else {
                        return Err("invalid_body".into());
                    }
                    self.db(
                        vec![sql(
                            "UPDATE drafts SET data=? WHERE conversation_id=?",
                            json!([stored.to_string(), key]),
                        )],
                        true,
                    )
                    .await?;
                    self.emit("draft.changed", json!({"conversationId":cid}));
                    return Ok(json!({"revision":current}));
                }
                if stored != *previous {
                    return Err("draft_changed".into());
                }
            } else if current != expected {
                return Err("draft_changed".into());
            }
        }
        let clear =
            op == "drafts.clear" || (a.get("previousFollowing").is_some() && value.is_null());
        let statement = if clear {
            sql("DELETE FROM drafts WHERE conversation_id=?", json!([key]))
        } else {
            if !value.is_object() {
                return Err("invalid_body".into());
            }
            // 同一个时钟刻度内也不能复用版本，包括清除后立刻重建的草稿。
            let revision = self.now.get().max(self.last_draft_revision.get() + 1);
            sql(
                "INSERT INTO drafts(conversation_id,data,updated_at) VALUES (?,?,?)
                 ON CONFLICT(conversation_id) DO UPDATE SET data=excluded.data,
                 updated_at=max(drafts.updated_at+1,excluded.updated_at) RETURNING updated_at",
                json!([key, value.to_string(), revision]),
            )
        };
        let writes = self.db(vec![statement], true).await?;
        let mut result = Value::Null;
        if clear && op == "drafts.saveVersion" {
            result = json!({"revision":0});
        } else if !clear {
            let revision = seq(&writes[0][0]["updated_at"])?;
            self.last_draft_revision.set(revision);
            if op == "drafts.saveVersion" {
                result = json!({"revision":revision});
            }
        }
        self.emit("draft.changed", json!({"conversationId":cid}));
        Ok(result)
    }
}
