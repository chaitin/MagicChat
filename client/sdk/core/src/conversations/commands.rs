use super::*;

impl Client {
    pub(crate) async fn create_conversation(&self, a: &Value, p: usize) -> Result {
        let (path, body) = match a["type"].as_str() {
            Some("direct") => ("direct", json!({"user_id":id(a,"userId")?})),
            Some("app") => ("apps", json!({"app_id":id(a,"appId")?})),
            Some("group") => (
                "groups",
                json!({"name":text(a,"name")?,"member_ids":array(&a["memberIds"])?,"app_ids":a["appIds"]}),
            ),
            _ => return Err("invalid_conversation".into()),
        };
        let result = self
            .http("POST", &format!("/conversations/{path}"), body, p)
            .await?;
        let cid = id(&result["conversation"], "id")?;
        if path == "groups" {
            return self.finish_group(&cid, "groups.create", p).await;
        }
        self.dirty(cid.clone());
        Ok(json!({"id":cid,"syncPending":true}))
    }
    pub(crate) async fn conversation_command(&self, op: &str, a: &Value, p: usize) -> Result {
        let cid = id(a, "conversationId")?;
        let base = format!("/conversations/{cid}");
        let toggle = if a["enabled"] == true {
            "PUT"
        } else {
            "DELETE"
        };
        let (verb, path, body) = match op {
            "pin" | "mute" => (toggle, format!("{base}/{op}"), Value::Null),
            "dismiss" => ("DELETE", base, Value::Null),
            "restore" => ("POST", format!("{base}/restore"), Value::Null),
            "topic.create" => (
                "POST",
                format!("{base}/messages/{}/topic", id(a, "messageId")?),
                Value::Null,
            ),
            "topic.archive" => (
                "POST",
                format!("/conversations/topics/{cid}/archive"),
                Value::Null,
            ),
            "topic.participate" => (
                "POST",
                format!("/conversations/topics/{cid}/participate"),
                Value::Null,
            ),
            _ => return Err("unknown_method".into()),
        };
        let response = self.http(verb, &path, body, p).await?;
        self.mark_command_dirty(&cid, &response)?;
        if matches!(op, "pin" | "mute" | "dismiss" | "restore") {
            let _guard = self.writer().await;
            if let Ok(mut state) = self.state(&cid) {
                match op {
                    "pin" => state["pinned"] = response["pinned"].clone(),
                    "mute" => state["muted"] = response["muted"].clone(),
                    _ => state["hidden"] = json!(op == "dismiss"),
                }
                self.db(vec![state_sql(&cid, &state)], true).await?;
                self.state(&cid)?;
                self.conversations
                    .borrow_mut()
                    .data
                    .insert(cid.clone(), state);
                self.emit("conversations.changed", json!({"ids":[cid],"removed":[]}));
            }
        }
        Ok(response)
    }
}
