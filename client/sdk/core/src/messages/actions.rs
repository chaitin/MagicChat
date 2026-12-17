use super::*;

impl Client {
    pub(crate) async fn message_action(&self, op: &str, a: &Value, p: usize) -> Result {
        let cid = id(a, "conversationId")?;
        let base = format!("/conversations/{cid}");
        let (verb, path, body) = match op {
            "messages.revoke" => (
                "POST",
                format!("{base}/messages/{}/revoke", id(a, "messageId")?),
                Value::Null,
            ),
            "react" => (
                "PUT",
                format!("{base}/messages/{}/reactions", id(a, "messageId")?),
                json!({"text":text(a,"text")?,"reacted":a["reacted"]}),
            ),
            "vote" => (
                "PUT",
                format!("{base}/messages/{}/choice-response", id(a, "messageId")?),
                json!({"option_ids":array(&a["optionIds"])?}),
            ),
            _ => return Err("unknown_method".into()),
        };
        let response = self.http(verb, &path, body, p).await?;
        self.mark_command_dirty(&cid, &response)?;
        if op == "messages.revoke" && self.state(&cid).is_ok() {
            let generation = self.conversations.borrow().generation;
            let messages = vec![
                response["message"].clone(),
                response["system_message"].clone(),
            ];
            self.commit_page(&cid, &messages, None, vec![], generation)
                .await?;
        } else if op == "react" || op == "vote" {
            let _guard = self.writer().await;
            let mid = id(a, "messageId")?;
            let rows = self.rows(
                &format!("SELECT {FIELDS} FROM messages WHERE id=? AND conversation_id=? AND revoked=0"),
                json!([blob(&mid),blob(&cid)]),
            ).await?;
            if let Some(row) = rows.first() {
                let mut item = store::decode(row)?;
                if op == "vote" {
                    // 现有协议只允许新增答复，撤回整条消息由 revoked 分支处理。
                    if response["choice"]["response_count"].as_i64()
                        < item["choice"]["response_count"].as_i64()
                    {
                        return Ok(response);
                    }
                    item["choice"] = response["choice"].clone();
                } else if response["reaction_version"].as_i64() >= item["reaction_version"].as_i64()
                {
                    item["reaction_version"] = response["reaction_version"].clone();
                    item["reactions"] = response["reactions"].clone();
                }
                let saved = self
                    .db(
                        vec![sql(
                            &format!(
                                "UPDATE messages SET data=? WHERE local_id=? RETURNING {FIELDS}"
                            ),
                            json!([item.to_string(), row["local_id"]]),
                        )],
                        true,
                    )
                    .await?;
                self.emit(
                    "messages.changed",
                    json!({"conversationId":cid,"ids":[mid],"message":record(&saved[0][0])?}),
                );
            }
        }
        Ok(response)
    }

    pub(crate) async fn reaction_users(&self, a: &Value, p: usize) -> Result {
        let cid = id(a, "conversationId")?;
        let generation = self.conversations.borrow().generation;
        let check = || {
            if self.conversations.borrow().generation != generation {
                Err("stale_response".to_owned())
            } else {
                Ok(())
            }
        };
        let mid = id(a, "messageId")?;
        let value = text(a, "text")?;
        if value.trim().is_empty() || value.chars().count() > 64 {
            return Err("invalid_reaction".into());
        }
        let query = value
            .bytes()
            .map(|c| format!("%{c:02X}"))
            .collect::<String>();
        let data = self
            .http(
                "GET",
                &format!("/conversations/{cid}/messages/{mid}/reactions/users?text={query}"),
                Value::Null,
                p,
            )
            .await?;
        check()?;
        if data["conversation_id"] != cid || data["message_id"] != mid || data["text"] != value {
            return Err("bad_response".into());
        }
        let mut users = array(&data["users"])?.clone();
        for user in &users {
            id(user, "id")?;
        }
        self.reaction_profiles(&mut users).await;
        check()?;
        Ok(Value::Array(users))
    }
}
