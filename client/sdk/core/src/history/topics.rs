use super::*;
fn topic_metadata(row: &Value) -> Result<&Value> {
    let t = &row["topic"];
    if row["type"] != "topic"
        || id(row, "id").is_err()
        || !row["name"].is_string()
        || !row["can_send"].is_boolean()
        || !t["archived"].is_boolean()
        || !t["participating"].is_boolean()
        || id(t, "parent_conversation_id").is_err()
        || row["id"] == t["parent_conversation_id"]
        || !matches!(
            t["parent_conversation_type"].as_str(),
            Some("group" | "direct" | "app")
        )
        || !t["parent_conversation_name"].is_string()
        || id(t, "source_message_id").is_err()
        || !sender(&t["source_sender"])
        || t["source_message_seq"].as_i64() <= Some(0)
    {
        return Err("bad_response".into());
    }
    Ok(t)
}
impl Client {
    pub(crate) async fn topic_detail(&self, a: &Value) -> Result {
        let cid = id(a, "conversationId")?;
        let mut data = self
            .history_get(&format!("/conversations/topics/{cid}"))
            .await?;
        let row = &data["conversation"];
        let meta = topic_metadata(row)?;
        let parent = &data["parent_conversation"];
        let source = &data["source_message"];
        if row["id"] != cid
            || parent["id"] != meta["parent_conversation_id"]
            || parent["type"] != meta["parent_conversation_type"]
            || !parent["name"].is_string()
            || source["id"] != meta["source_message_id"]
            || source["seq"] != meta["source_message_seq"]
            || !source["summary"].is_string()
            || !source["created_at"].is_string()
            || source["sender"]["id"] != meta["source_sender"]["id"]
            || source["sender"]["type"] != meta["source_sender"]["type"]
            || !data["can_participate"].is_boolean()
            || !data["can_archive"].is_boolean()
        {
            return Err("bad_response".into());
        }
        self.check_visible(&id(parent, "id")?, seq(&source["seq"])?)?;
        if !source["revoked_at"].is_null() {
            data["source_message"]
                .as_object_mut()
                .unwrap()
                .retain(|k, _| {
                    matches!(
                        k.as_str(),
                        "id" | "seq" | "sender" | "created_at" | "revoked_at"
                    )
                });
            data["source_message"]["summary"] = json!("该消息已被撤回");
        } else if source["body"].is_object() {
            data["source_message"]["summary"] = json!(format_message_summary(source));
        }
        let mut out =
            json!({"canParticipate":data["can_participate"],"canArchive":data["can_archive"]});
        out["conversation"] = data["conversation"].take();
        out["parentConversation"] = data["parent_conversation"].take();
        out["sourceMessage"] = data["source_message"].take();
        Ok(out)
    }
    pub(crate) async fn topic_list(&self, a: &Value) -> Result {
        only_fields(a, &["parentId", "status", "cursor", "limit"])?;
        let parent = id(a, "parentId")?;
        let limit = page_limit(a)?;
        let previous = cursor(&a["cursor"])?;
        let status = match a.get("status") {
            None => "all",
            Some(v) => v.as_str().unwrap_or_default(),
        };
        if !matches!(status, "all" | "active" | "archived") {
            return Err("invalid_status".into());
        }
        let mut path = format!("/conversations/{parent}/topics?limit={limit}&status={status}");
        if let Some(s) = previous {
            path.push_str("&cursor=");
            path.push_str(s)
        }
        let data = self.history_get(&path).await?;
        let mut seen = HashSet::new();
        for row in array(&data["topics"])? {
            let meta = topic_metadata(row)?;
            if meta["parent_conversation_id"] != parent
                || !seen.insert(id(row, "id")?)
                || (status != "all" && meta["archived"] != (status == "archived"))
            {
                return Err("bad_response".into());
            }
            self.check_visible(&parent, seq(&meta["source_message_seq"])?)?;
        }
        page(data, "topics", limit, previous)
    }
}
