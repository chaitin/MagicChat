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
        let generation = self.conversations.borrow().generation;
        let mut ui_vote = None;
        let mut ui_submission = None;
        let mut new_pending = false;
        if op == "vote" {
            let _guard = self.writer().await;
            let mid = id(a, "messageId")?;
            let rows = self.rows("SELECT local_id,data FROM messages WHERE id=? AND conversation_id=? AND revoked=0",json!([blob(&mid),blob(&cid)])).await?;
            if let Some(row) = rows.first() {
                let mut item = decode(row)?;
                if item["body"]["type"] == "ui" {
                    ui_submission = Some(self.begin_ui_vote(&mid)?);
                    if !ui_choices::valid_answer(&item["body"], &a["optionIds"], false) {
                        return Err("invalid_choice".into());
                    }
                    ui_vote = Some(item["body"].clone());
                    let options = array(&a["optionIds"])?;
                    let same = |old: &Value| {
                        old.as_array().is_some_and(|ids| {
                            ids.len() == options.len() && ids.iter().all(|id| options.contains(id))
                        })
                    };
                    if !item["ui_choice_pending"].is_null() && !same(&item["ui_choice_pending"]) {
                        return Err("choice_pending".into());
                    }
                    if (item["verified_my_choice_version"].is_null()
                        || item["ui_choice_needs_verification"] == true
                        || item["verified_my_choice_version"].as_i64()
                            < item["required_my_choice_version"].as_i64())
                        && item["ui_choice_pending"].is_null()
                    {
                        return Err("choice_unverified".into());
                    }
                    if item["choice"]["my_option_ids"]
                        .as_array()
                        .is_some_and(|ids| !ids.is_empty())
                        && !same(&item["choice"]["my_option_ids"])
                    {
                        return Err("choice_already_answered".into());
                    }
                    new_pending = item["ui_choice_pending"].is_null();
                    item["ui_choice_pending"] = a["optionIds"].clone();
                    self.db(
                        vec![sql(
                            "UPDATE messages SET data=? WHERE local_id=?",
                            json!([item.to_string(), row["local_id"]]),
                        )],
                        true,
                    )
                    .await?;
                    self.emit(
                        "messages.changed",
                        json!({"conversationId":cid,"ids":[mid]}),
                    );
                }
            }
        }
        let response = if ui_vote.is_some() {
            // Track this HTTP attempt separately from the durable local pending
            // write. A definitive rejection cannot undo an older uncertain vote.
            let request = self.at(p);
            match request.http(verb, &path, body, p).await {
                Ok(response) => response,
                Err(code) => {
                    if new_pending
                        && matches!(
                            request.execution.get(),
                            runtime::Execution::BeforeEffect | runtime::Execution::Rejected
                        )
                    {
                        self.reject_ui_vote(&cid, &id(a, "messageId")?, generation)
                            .await?;
                    }
                    return Err(code);
                }
            }
        } else {
            self.http(verb, &path, body, p).await?
        };
        if let Some(ui) = &ui_vote {
            if self.conversations.borrow().generation != generation || !self.ready.get() {
                return Err("stale_response".into());
            }
            if response["conversation_id"] != cid
                || response["message_id"] != a["messageId"]
                || response["choice"].as_object().is_none_or(|o| o.len() != 1)
                || !ui_choices::valid_answer(ui, &response["choice"]["my_option_ids"], false)
                || seq(&response["my_choice_version"]).is_err()
            {
                return Err("bad_response".into());
            }
        }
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
                    if item["body"]["type"] != "ui"
                        && response["choice"]["response_count"].as_i64()
                            < item["choice"]["response_count"].as_i64()
                    {
                        return Ok(response);
                    }
                    if ui_vote.is_some()
                        && item["verified_my_choice_version"].as_i64()
                            > response["my_choice_version"].as_i64()
                    {
                        return Ok(response);
                    }
                    item["choice"] = response["choice"].clone();
                    item.as_object_mut().unwrap().remove("ui_choice_pending");
                    if item["body"]["type"] == "ui" {
                        item["verified_my_choice_version"] =
                            json!(seq(&response["my_choice_version"])?);
                    }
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
        drop(ui_submission);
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
