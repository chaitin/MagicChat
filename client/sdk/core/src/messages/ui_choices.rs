use super::*;

pub(super) fn definition(body: &Value) -> Option<&Value> {
    if body["type"] != "ui" || body["version"] != 1 {
        return None;
    }
    for block in body["blocks"].as_array()? {
        if block["type"] == "choice" {
            return Some(block);
        }
        if block["type"] == "row" {
            if let Some(choice) = block["items"]
                .as_array()?
                .iter()
                .find(|b| b["type"] == "choice")
            {
                return Some(choice);
            }
        }
    }
    None
}
fn has_ui_choice(body: &Value) -> bool {
    definition(body).is_some()
}
fn a_window_id(page: &Value) -> Option<String> {
    page["windowId"].as_str().map(str::to_owned)
}

pub(super) struct UIVoteGuard {
    client: Client,
    message_id: String,
}
impl Drop for UIVoteGuard {
    fn drop(&mut self) {
        self.client
            .conversations
            .borrow_mut()
            .ui_submitting
            .remove(&self.message_id);
    }
}
pub(super) fn valid_answer(body: &Value, answer: &Value, empty: bool) -> bool {
    let Some(definition) = definition(body) else {
        return false;
    };
    let Some(ids) = answer.as_array() else {
        return false;
    };
    let Some(options) = definition["options"].as_array() else {
        return false;
    };
    let mut seen = HashSet::new();
    (empty || !ids.is_empty())
        && (definition["selection"] != "single" || ids.len() <= 1)
        && ids.iter().all(|id| {
            id.as_str()
                .is_some_and(|id| seen.insert(id) && options.iter().any(|o| o["id"] == id))
        })
}

impl Client {
    pub(super) fn begin_ui_vote(&self, mid: &str) -> Result<UIVoteGuard> {
        if !self
            .conversations
            .borrow_mut()
            .ui_submitting
            .insert(mid.to_owned())
        {
            return Err("choice_pending".into());
        }
        Ok(UIVoteGuard {
            client: self.clone(),
            message_id: mid.to_owned(),
        })
    }

    pub(super) async fn reject_ui_vote(&self, cid: &str, mid: &str, generation: u64) -> Result<()> {
        let _guard = self.writer().await;
        if !self.ready.get() || self.conversations.borrow().generation != generation {
            return Ok(());
        }
        let rows = self.db(vec![sql(
            "UPDATE messages SET data=json_remove(data,'$.ui_choice_pending') WHERE id=? AND conversation_id=? AND revoked=0 RETURNING local_id",
            json!([blob(mid),blob(cid)]),
        )],true).await?;
        if !array(&rows[0])?.is_empty() {
            self.emit(
                "messages.changed",
                json!({"conversationId":cid,"ids":[mid]}),
            );
        }
        Ok(())
    }

    pub(crate) fn ui_window_epoch(&self, cid: &str) -> u64 {
        self.conversations
            .borrow()
            .ui_epochs
            .get(cid)
            .copied()
            .unwrap_or_default()
    }
    pub(crate) fn ui_window(&self, a: &Value, open: bool) -> Result {
        let cid = id(a, "conversationId")?;
        let window = id(a, "windowId")?;
        let mut state = self.conversations.borrow_mut();
        if open {
            state
                .ui_windows
                .entry(cid.clone())
                .or_default()
                .insert(window.clone());
            state.ui_window_messages.entry((cid, window)).or_default();
        } else if state.ui_windows.get_mut(&cid).is_some() {
            let last = {
                let windows = state.ui_windows.get_mut(&cid).unwrap();
                windows.remove(&window);
                windows.is_empty()
            };
            state
                .ui_window_messages
                .remove(&(cid.clone(), window.clone()));
            let retained = state
                .ui_window_messages
                .iter()
                .filter(|((id, _), _)| id == &cid)
                .flat_map(|(_, ids)| ids.iter().cloned())
                .collect::<HashSet<_>>();
            if let Some(loaded) = state.ui_loaded.get_mut(&cid) {
                loaded.retain(|mid| retained.contains(mid));
            }
            if let Some(opened) = state.ui_opened.get_mut(&cid) {
                opened.retain(|mid| retained.contains(mid));
            }
            let epoch = state.ui_epochs.get(&cid).copied().unwrap_or_default();
            state
                .ui_refreshes
                .remove(&(cid.clone(), epoch, Some(window.clone())));
            for ((id, _, _), pending) in state.ui_refreshes.iter_mut() {
                if id == &cid {
                    pending.retain(|mid| retained.contains(mid));
                }
            }
            if last {
                state.ui_windows.remove(&cid);
                state.ui_loaded.remove(&cid);
                state.ui_opened.remove(&cid);
                state.ui_refreshes.retain(|(id, _, _), _| id != &cid);
                *state.ui_epochs.entry(cid).or_default() += 1;
            }
        }
        Ok(Value::Null)
    }

    // Keep choices from every loaded page: fetching older history does not
    // replace pages the consumer still displays. Never enroll unloaded history.
    pub(crate) async fn verify_ui_window(
        &self,
        cid: &str,
        page: &mut Value,
        local_only: bool,
    ) -> Result<()> {
        let window = a_window_id(page);
        if window.as_ref().is_some_and(|wid| {
            !self
                .conversations
                .borrow()
                .ui_windows
                .get(cid)
                .is_some_and(|windows| windows.contains(wid))
        }) {
            return Ok(());
        }
        let ids = array(&page["messages"])?
            .iter()
            .filter(|m| has_ui_choice(&m["body"]) && m["revoked_at"].is_null())
            .map(|m| id(m, "id"))
            .collect::<Result<HashSet<_>>>()?;
        let epoch = self.ui_window_epoch(cid);
        // A cache-only reread can introduce choices into an active display
        // window after synchronization has already calibrated its loaded rows.
        // Keep the page local while scheduling verification for those choices.
        let verify_availability = self.online.get() && (!local_only || window.is_some());
        let availability = {
            let mut state = self.conversations.borrow_mut();
            if !ids.is_empty()
                && window.as_ref().is_some_and(|wid| {
                    state
                        .ui_windows
                        .get(cid)
                        .is_some_and(|windows| windows.contains(wid))
                })
            {
                if let Some(window) = &window {
                    state
                        .ui_window_messages
                        .entry((cid.to_owned(), window.clone()))
                        .or_default()
                        .extend(ids.iter().cloned());
                }
                state
                    .ui_loaded
                    .entry(cid.to_owned())
                    .or_default()
                    .extend(ids.iter().cloned());
                if verify_availability {
                    let opened = state.ui_opened.entry(cid.to_owned()).or_default();
                    ids.difference(opened).cloned().collect::<HashSet<_>>()
                } else {
                    HashSet::new()
                }
            } else {
                ids
            }
        };
        if verify_availability && !availability.is_empty() {
            // Return local content without waiting for the network. Until the
            // background availability check completes, controls remain disabled.
            {
                let _guard = self.writer().await;
                if epoch != self.ui_window_epoch(cid) || !self.ready.get() {
                    return Ok(());
                }
                self.invalidate_ui_choices(cid, &availability).await?;
                // Only a durable availability marker can suppress subsequent
                // retries. Start its background work before any local reread
                // can fail, and leave failed writes eligible for another read.
                if epoch == self.ui_window_epoch(cid) {
                    if let Some(wid) = &window {
                        let mut state = self.conversations.borrow_mut();
                        if state
                            .ui_windows
                            .get(cid)
                            .is_some_and(|windows| windows.contains(wid))
                        {
                            state
                                .ui_opened
                                .entry(cid.to_owned())
                                .or_default()
                                .extend(availability.iter().cloned());
                        }
                    }
                    self.schedule_ui_refresh(cid, availability.clone(), epoch, window.clone());
                }
            }
            let floor = seq(&self.state(cid)?["history_visible_from_seq"])?;
            // Re-read local rows after invalidation and preserve the current
            // visibility boundary while the background check is pending.
            let anchor = page["targetIndex"].as_u64().and_then(|index| {
                page["messages"]
                    .get(index as usize)
                    .map(|item| item["id"].clone())
            });
            if let Some(items) = page["messages"].as_array_mut() {
                let mut refreshed = Vec::with_capacity(items.len());
                for item in std::mem::take(items) {
                    // The state refresh may also advance the visibility boundary.
                    if item["seq"].as_i64().is_some_and(|n| n < floor) {
                        continue;
                    }
                    if !has_ui_choice(&item["body"]) {
                        refreshed.push(item);
                        continue;
                    }
                    let mid = id(&item, "id")?;
                    let rows = self
                        .rows(
                            &format!(
                                "SELECT {FIELDS} FROM messages WHERE id=? AND conversation_id=?"
                            ),
                            json!([blob(&mid), blob(cid)]),
                        )
                        .await?;
                    if let Some(row) = rows.first() {
                        refreshed.push(record(row)?);
                    }
                }
                *items = refreshed;
            }
            if let Some(anchor) = anchor {
                let index = array(&page["messages"])?
                    .iter()
                    .position(|item| item["id"] == anchor)
                    .ok_or("message_unavailable")?;
                page["targetIndex"] = json!(index);
            }
        }
        Ok(())
    }

    async fn invalidate_ui_choices(&self, cid: &str, ids: &HashSet<String>) -> Result<()> {
        let changed = self.db(ids.iter().map(|mid| sql(
            "UPDATE messages SET data=json_set(data,'$.ui_choice_needs_verification',json('true'),'$.ui_choice_check',COALESCE(json_extract(data,'$.ui_choice_check'),0)+1) WHERE id=? AND conversation_id=? AND revoked=0 RETURNING local_id",
            json!([blob(mid),blob(cid)])
        )).collect(),true).await?;
        if changed.as_array().is_some_and(|batches| {
            batches
                .iter()
                .any(|batch| batch.as_array().is_some_and(|rows| !rows.is_empty()))
        }) {
            self.emit("messages.changed", json!({"conversationId":cid,"ids":ids}));
        }
        Ok(())
    }

    fn schedule_ui_refresh(
        &self,
        cid: &str,
        ids: HashSet<String>,
        epoch: u64,
        window: Option<String>,
    ) {
        if epoch != self.ui_window_epoch(cid) {
            return;
        }
        let key = (cid.to_owned(), epoch, window);
        {
            let mut state = self.conversations.borrow_mut();
            if let Some(pending) = state.ui_refreshes.get_mut(&key) {
                pending.extend(ids);
                return;
            }
            state.ui_refreshes.insert(key.clone(), ids);
        }
        let c = self.at(LOW);
        self.spawn(async move {
            loop {
                let ids = {
                    let mut state = c.conversations.borrow_mut();
                    match state.ui_refreshes.get_mut(&key) {
                        Some(pending) if !pending.is_empty() && c.ready.get() && c.online.get() => {
                            std::mem::take(pending)
                        }
                        _ => {
                            state.ui_refreshes.remove(&key);
                            return;
                        }
                    }
                };
                if key.2.as_ref().is_some_and(|wid| {
                    !c.conversations
                        .borrow()
                        .ui_windows
                        .get(&key.0)
                        .is_some_and(|windows| windows.contains(wid))
                }) {
                    c.conversations.borrow_mut().ui_refreshes.remove(&key);
                    return;
                }
                if let Err(code) = c
                    .refresh_ui_choices(std::slice::from_ref(&key.0), LOW, &ids, key.2.as_deref())
                    .await
                {
                    if c.ui_window_epoch(&key.0) == key.1 {
                        if let Some(opened) = c.conversations.borrow_mut().ui_opened.get_mut(&key.0)
                        {
                            opened.retain(|mid| !ids.contains(mid));
                        }
                    }
                    c.emit("sync.failed", json!({"conversationId":key.0,"code":code}));
                }
            }
        });
    }

    pub(crate) async fn reconcile_loaded_ui_availability(&self, p: usize) -> Result<()> {
        let (ids, messages) = {
            let state = self.conversations.borrow();
            (
                state.ui_loaded.keys().cloned().collect::<Vec<_>>(),
                state
                    .ui_loaded
                    .values()
                    .flatten()
                    .cloned()
                    .collect::<HashSet<_>>(),
            )
        };
        self.refresh_ui_choices(&ids, p, &messages, None).await
    }
    pub(crate) async fn reconcile_loaded_ui(&self, p: usize) -> Result<()> {
        let ids = self
            .conversations
            .borrow()
            .ui_loaded
            .iter()
            .filter(|(_, messages)| !messages.is_empty())
            .map(|(cid, _)| cid.clone())
            .collect::<Vec<_>>();
        self.refresh_ui_choices(&ids, p, &HashSet::new(), None)
            .await
    }

    async fn refresh_ui_choices(
        &self,
        ids: &[String],
        p: usize,
        availability_ids: &HashSet<String>,
        window: Option<&str>,
    ) -> Result<()> {
        let epochs = ids
            .iter()
            .map(|cid| (cid.clone(), self.ui_window_epoch(cid)))
            .collect::<HashMap<_, _>>();
        let owned = self.conversations.borrow().ui_loaded.clone();
        let _sync = self.sync_lock.lock().await;
        let current = ids
            .iter()
            .filter(|cid| self.ui_window_epoch(cid) == epochs[*cid])
            .cloned()
            .collect::<Vec<_>>();
        for chunk in current.chunks(100) {
            if !self.ready.get() || !self.online.get() {
                return Ok(());
            }
            self.states(chunk, p).await?;
            for cid in chunk {
                if window.is_some_and(|wid| {
                    !self
                        .conversations
                        .borrow()
                        .ui_windows
                        .get(cid)
                        .is_some_and(|windows| windows.contains(wid))
                }) {
                    continue;
                }
                if self.ui_window_epoch(cid) != epochs[cid] || self.state(cid).is_err() {
                    continue;
                }
                let availability = availability_ids
                    .iter()
                    .filter(|mid| {
                        !owned.get(cid).is_some_and(|ids| ids.contains(*mid))
                            || self
                                .conversations
                                .borrow()
                                .ui_loaded
                                .get(cid)
                                .is_some_and(|ids| ids.contains(*mid))
                    })
                    .cloned()
                    .collect::<HashSet<_>>();
                if !availability.is_empty() {
                    let _guard = self.writer().await;
                    if self.ui_window_epoch(cid) != epochs[cid] {
                        continue;
                    }
                    self.invalidate_ui_choices(cid, &availability).await?;
                }
                if self.ui_window_epoch(cid) != epochs[cid] {
                    continue;
                }
                if window.is_some_and(|wid| {
                    !self
                        .conversations
                        .borrow()
                        .ui_windows
                        .get(cid)
                        .is_some_and(|windows| windows.contains(wid))
                }) {
                    continue;
                }
                let availability = availability
                    .into_iter()
                    .filter(|mid| {
                        !owned.get(cid).is_some_and(|ids| ids.contains(mid))
                            || self
                                .conversations
                                .borrow()
                                .ui_loaded
                                .get(cid)
                                .is_some_and(|ids| ids.contains(mid))
                    })
                    .collect();
                self.calibrate_ui_choices(cid, p, &availability).await?;
            }
        }
        Ok(())
    }

    pub(crate) async fn calibrate_loaded_ui(&self, cid: &str, p: usize) -> Result<()> {
        self.calibrate_ui_choices(cid, p, &HashSet::new()).await
    }

    async fn calibrate_ui_choices(
        &self,
        cid: &str,
        p: usize,
        availability_ids: &HashSet<String>,
    ) -> Result<()> {
        self.calibrate_ui_round(cid, p, availability_ids, 0).await
    }

    async fn calibrate_ui_round(
        &self,
        cid: &str,
        p: usize,
        availability_ids: &HashSet<String>,
        round: usize,
    ) -> Result<()> {
        let state = self.state(cid)?;
        let Some(expected) = state.get("my_choice_version").map(seq).transpose()? else {
            return Ok(());
        };
        let mut ids = self
            .conversations
            .borrow()
            .ui_loaded
            .get(cid)
            .cloned()
            .unwrap_or_default();
        let owned = ids.clone();
        // A one-shot query may refresh its own page, but never enroll it in
        // ongoing polling without an active observation handle.
        ids.extend(availability_ids.iter().cloned());
        let ids = ids.into_iter().collect::<Vec<_>>();
        let epoch = self.ui_window_epoch(cid);
        let generation = self.conversations.borrow().generation;
        let mut stale_ids = vec![];
        let mut checks = HashMap::new();
        for mid in &ids {
            let rows = self
                .rows(
                    "SELECT data FROM messages WHERE id=? AND conversation_id=? AND revoked=0",
                    json!([blob(mid), blob(cid)]),
                )
                .await?;
            if let Some(row) = rows.first() {
                let item = decode(row)?;
                // Private versions cannot confirm public availability:
                // revocation/deletion does not advance this version.
                let needs_verification = (round == 0 && availability_ids.contains(mid))
                    || item["ui_choice_needs_verification"] == true
                    || item["verified_my_choice_version"]
                        .as_i64()
                        .is_none_or(|v| v < expected);
                if !has_ui_choice(&item["body"]) {
                    self.forget_loaded_ui(cid, mid);
                } else if needs_verification {
                    checks.insert(mid.clone(), item["ui_choice_check"].clone());
                    stale_ids.push(mid.clone());
                }
            } else {
                self.forget_loaded_ui(cid, mid);
            }
        }
        // Batch only messages that need snapshots, so retained verified pages
        // cannot fragment one newly opened page into extra requests.
        for batch in stale_ids.chunks(100) {
            if epoch != self.ui_window_epoch(cid) {
                return Ok(());
            }
            let still_loaded = |mid: &String| {
                !owned.contains(mid)
                    || self
                        .conversations
                        .borrow()
                        .ui_loaded
                        .get(cid)
                        .is_some_and(|loaded| loaded.contains(mid))
            };
            let stale = batch
                .iter()
                .filter(|mid| still_loaded(mid))
                .cloned()
                .collect::<Vec<_>>();
            if stale.is_empty() {
                continue;
            }
            let result = self
                .http(
                    "POST",
                    &format!("/conversations/{cid}/messages/choices/query"),
                    json!({"message_ids":stale}),
                    p,
                )
                .await?;
            if self.conversations.borrow().generation != generation || !self.ready.get() {
                return Err("stale_response".into());
            }
            if epoch != self.ui_window_epoch(cid) {
                return Ok(());
            }
            if result["conversation_id"] != cid {
                return Err("bad_response".into());
            }
            let verified = seq(&result["my_choice_version"])?;
            if verified < expected {
                return Err("stale_response".into());
            }
            let snapshots = array(&result["snapshots"])?;
            if snapshots.len() != stale.len() {
                return Err("bad_response".into());
            }
            let _guard = self.writer().await;
            if self.conversations.borrow().generation != generation {
                return Err("stale_response".into());
            }
            if epoch != self.ui_window_epoch(cid) {
                return Ok(());
            }
            let mut writes = vec![];
            let mut unavailable = vec![];
            let mut seen = HashSet::new();
            for snapshot in snapshots {
                let mid = id(snapshot, "message_id")?;
                if !stale.contains(&mid) || !seen.insert(mid.clone()) {
                    return Err("bad_response".into());
                }
                if !still_loaded(&mid) {
                    continue;
                }
                let rows=self.rows("SELECT local_id,data FROM messages WHERE id=? AND conversation_id=? AND revoked=0",json!([blob(&mid),blob(cid)])).await?;
                let Some(row) = rows.first() else {
                    self.forget_loaded_ui(cid, &mid);
                    continue;
                };
                let mut item = decode(row)?;
                // Public availability can change without advancing the private
                // answer version. A late snapshot cannot satisfy a newer check.
                if checks.get(&mid) != Some(&item["ui_choice_check"]) {
                    continue;
                }
                if item["verified_my_choice_version"]
                    .as_i64()
                    .is_some_and(|n| n > verified)
                {
                    continue;
                }
                match snapshot["status"].as_str() {
                    Some("deleted" | "revoked") => {
                        unavailable.push(mid.clone());
                        writes.push(sql(
                            "DELETE FROM messages WHERE local_id=?",
                            json!([row["local_id"]]),
                        ));
                    }
                    Some("active") => {
                        let choice = &snapshot["choice"];
                        let options = array(&choice["my_option_ids"])?;
                        if choice.as_object().is_none_or(|o| o.len() != 1)
                            || !valid_answer(&item["body"], &choice["my_option_ids"], true)
                        {
                            return Err("bad_response".into());
                        }
                        item["choice"] = choice.clone();
                        if !options.is_empty() {
                            item.as_object_mut().unwrap().remove("ui_choice_pending");
                        }
                        item["verified_my_choice_version"] = json!(verified);
                        item.as_object_mut()
                            .unwrap()
                            .remove("ui_choice_needs_verification");
                        writes.push(sql(
                            "UPDATE messages SET data=? WHERE local_id=?",
                            json!([item.to_string(), row["local_id"]]),
                        ));
                    }
                    _ => return Err("bad_response".into()),
                }
            }
            let mut advanced = None;
            if verified > seq(&self.state(cid)?["my_choice_version"])? {
                let mut state = self.state(cid)?;
                state["my_choice_version"] = json!(verified);
                writes.push(crate::conversations::state_sql(cid, &state));
                writes.push(sql(
                    "UPDATE messages SET data=json_set(data,'$.required_my_choice_version',CAST(? AS INTEGER)) WHERE conversation_id=? AND revoked=0 AND json_extract(data,'$.body.type')='ui' AND COALESCE(json_extract(data,'$.verified_my_choice_version'),-1) < ?",
                    json!([verified,blob(cid),verified]),
                ));
                advanced = Some(state);
            }
            if !writes.is_empty() {
                self.db(writes, true).await?;
                if let Some(state) = advanced {
                    self.conversations
                        .borrow_mut()
                        .data
                        .insert(cid.to_owned(), state);
                }
                if !unavailable.is_empty() {
                    self.invalidate_files();
                }
                for mid in unavailable {
                    self.forget_loaded_ui(cid, &mid);
                }
                self.emit("messages.changed", json!({"conversationId":cid,"ids":ids}));
            }
        }
        if epoch == self.ui_window_epoch(cid)
            && seq(&self.state(cid)?["my_choice_version"])? > expected
        {
            if round < 2 {
                let retry = ids
                    .iter()
                    .filter(|mid| {
                        !owned.contains(*mid)
                            || self
                                .conversations
                                .borrow()
                                .ui_loaded
                                .get(cid)
                                .is_some_and(|loaded| loaded.contains(*mid))
                    })
                    .cloned()
                    .collect();
                Box::pin(self.calibrate_ui_round(cid, p, &retry, round + 1)).await?;
            } else {
                // Keep work bounded under a continuously changing server. The
                // ordinary sync scheduler retries the still-disabled controls.
                self.dirty(cid.to_owned());
            }
        }
        Ok(())
    }

    fn forget_loaded_ui(&self, cid: &str, mid: &str) {
        let mut state = self.conversations.borrow_mut();
        for ((id, _), ids) in state.ui_window_messages.iter_mut() {
            if id == cid {
                ids.remove(mid);
            }
        }
        if let Some(loaded) = state.ui_loaded.get_mut(cid) {
            loaded.remove(mid);
        }
        if let Some(opened) = state.ui_opened.get_mut(cid) {
            opened.remove(mid);
        }
    }
}

#[test]
fn extracts_only_supported_ui_choices() {
    assert!(has_ui_choice(
        &json!({"type":"ui","version":1,"blocks":[{"type":"row","items":[{"type":"text"},{"type":"choice"}]}]})
    ));
    assert!(!has_ui_choice(
        &json!({"type":"ui","version":2,"blocks":[{"type":"choice"}]})
    ));
}
