//! 单批资料校准：发起请求 → 验证并组装变更 → 事务提交 → 发布内存结果。
use super::*;
use store::sql;

struct Changes<'a> {
    writes: Vec<Value>,
    removed: Vec<Id>,
    updates: Vec<(Id, Profile, &'a Value)>,
}

impl Client {
    pub(super) async fn resolve_batch(
        &self,
        kind: &'static str,
        ids: &[Id],
        p: usize,
        epoch: u64,
    ) -> Result<()> {
        let (mut requests, basic) = self.profile_requests(kind, ids);
        while !requests.is_empty() {
            let data = self
                .http(
                    "POST",
                    &format!(
                        "/v2/resolve/{kind}{}",
                        if basic { "?include_members=false" } else { "" }
                    ),
                    json!({"items":requests}),
                    p,
                )
                .await?;
            // 延期项沿用原请求版本，下一轮网络等待前必须释放写入许可。
            let _guard = self.writer().await;
            if epoch != self.profiles.borrow().validation_epoch {
                return Err("stale_profile".into());
            }
            let changes = self.profile_changes(kind, basic, &requests, &data)?;
            self.commit_profiles(kind, changes, epoch).await?;
            let deferred = array(&data["deferred"])?;
            requests.retain(|item| deferred.contains(&item["id"]));
        }
        let mut state = self.profiles.borrow_mut();
        for &uid in ids {
            let key = (kind, uid);
            if let Some(v) = state.cache.get(&key) {
                if state
                    .versions
                    .get(&key)
                    .is_some_and(|floor| *floor > v.version)
                {
                    state.jobs.get_mut(&key).unwrap().superseded = true;
                } else if !state.jobs[&key].invalidated && !state.jobs[&key].superseded {
                    state.recheck.remove(&key);
                }
            }
        }
        Ok(())
    }

    fn profile_requests(&self, kind: &'static str, ids: &[Id]) -> (Vec<Value>, bool) {
        let mut requests = vec![];
        let basic;
        {
            let mut state = self.profiles.borrow_mut();
            basic = kind == "groups"
                && ids
                    .iter()
                    .all(|uid| !state.jobs[&(kind, *uid)].needs_members);
            for &uid in ids {
                let key = (kind, uid);
                let job = &state.jobs[&key];
                if job.invalidated {
                    continue;
                }
                let mut req = json!({"id":uid});
                if let Some(v) = state.cache.get(&key) {
                    if job.required != Freshness::Full
                        && (kind != "groups" || v.members.is_some() || basic && v.basic)
                    {
                        req["version"] = json!(if basic {
                            v.version
                        } else {
                            v.members_version.unwrap_or(v.version)
                        });
                    }
                }
                let job = state.jobs.get_mut(&key).unwrap();
                job.basic_sent = basic;
                job.served = if req["version"].is_null() {
                    Freshness::Full
                } else {
                    Freshness::Conditional
                };
                requests.push(req);
            }
        }
        (requests, basic)
    }

    fn profile_changes<'a>(
        &self,
        kind: &'static str,
        basic: bool,
        requests: &[Value],
        data: &'a Value,
    ) -> Result<Changes<'a>> {
        let mut expected = requests
            .iter()
            .map(|v| Id::read(&v["id"]))
            .collect::<Result<HashSet<_>>>()?;
        let mut take = |v: &Value| -> Result<Id> {
            let uid = Id::read(v)?;
            if expected.remove(&uid) {
                Ok(uid)
            } else {
                Err("bad_response".into())
            }
        };
        let mut writes = vec![];
        let mut removed = vec![];
        let mut updates = vec![];
        for raw in array(&data[kind])? {
            let uid = take(&raw["id"])?;
            let key = (kind, uid);
            let ver = seq(&raw["version"])?;
            {
                let mut state = self.profiles.borrow_mut();
                if state.jobs[&key].invalidated || state.jobs[&key].superseded {
                    continue;
                }
                if state.cache.get(&key).is_some_and(|old| old.version > ver)
                    || state.versions.get(&key).is_some_and(|floor| *floor > ver)
                {
                    state.jobs.get_mut(&key).unwrap().superseded = true;
                    continue;
                }
            }
            let mut profile = Profile::parse(kind, raw)?;
            if profile.basic && !basic {
                return Err("bad_response".into());
            }
            if let Some(previous) = self.profiles.borrow().cache.get(&key) {
                profile.preserve_details(previous);
            }
            if kind == "groups" && !profile.basic && profile.members.is_none() {
                writes.push(sql(
                    "DELETE FROM directory_entries WHERE scope='joined_group_ids' AND id=?",
                    json!([uid.blob()]),
                ));
            }
            profile.save(kind, uid, self.now.get(), &mut writes);
            updates.push((uid, profile, raw));
        }
        for raw in array(&data["unchanged"])? {
            let uid = take(raw)?;
            let key = (kind, uid);
            let state = self.profiles.borrow();
            if !state.jobs[&key].invalidated
                && (!state.cache.contains_key(&key)
                    || state.jobs[&key].served != Freshness::Conditional)
            {
                return Err("missing_snapshot".into());
            }
        }
        for raw in array(&data["removed"])? {
            let uid = take(raw)?;
            if self.profiles.borrow().jobs[&(kind, uid)].superseded
                || self.profiles.borrow().jobs[&(kind, uid)].invalidated
            {
                continue;
            }
            writes.push(sql(
                &format!("DELETE FROM {kind} WHERE id=?"),
                json!([uid.blob()]),
            ));
            if kind == "groups" {
                writes.push(sql(
                    "DELETE FROM group_members WHERE group_id=?",
                    json!([uid.blob()]),
                ));
            }
            if let Some(statement) = directory::remove_entry(kind, &uid) {
                writes.push(statement)
            }
            removed.push(uid);
        }
        let deferred = array(&data["deferred"])?;
        for v in deferred {
            take(v)?;
        }
        if !expected.is_empty() || deferred.len() == requests.len() {
            return Err("bad_response".into());
        }
        Ok(Changes {
            writes,
            removed,
            updates,
        })
    }

    async fn commit_profiles(
        &self,
        kind: &'static str,
        changes: Changes<'_>,
        epoch: u64,
    ) -> Result<()> {
        let Changes {
            mut writes,
            removed,
            updates,
        } = changes;
        let revoked = if kind == "groups" {
            let public = updates
                .iter()
                .filter(|(_, v, _)| !v.basic && v.members.is_none())
                .map(|(uid, _, _)| *uid);
            self.append_revoked_history(removed.iter().copied().chain(public), &mut writes)
        } else {
            vec![]
        };
        if !writes.is_empty() {
            if let Err(code) = self.db(writes, true).await {
                if matches!(kind, "groups" | "apps") {
                    for &uid in &removed {
                        self.directory.removed(kind, &uid);
                        self.failed_purge(kind, uid).await;
                    }
                }
                for (uid, profile, _) in &updates {
                    if kind == "groups" && !profile.basic && profile.members.is_none() {
                        self.failed_purge(kind, *uid).await;
                    }
                }
                return Err(code);
            }
        }
        self.invalidate_history(&revoked);
        self.publish_profiles(kind, removed, updates, epoch)
    }

    fn publish_profiles(
        &self,
        kind: &'static str,
        mut removed: Vec<Id>,
        updates: Vec<(Id, Profile, &Value)>,
        epoch: u64,
    ) -> Result<()> {
        let mut state = self.profiles.borrow_mut();
        if epoch != state.validation_epoch {
            return Err("stale_profile".into());
        }
        removed.retain(|uid| {
            if kind == "groups" {
                self.members_revoked(uid);
            }
            self.directory.removed(kind, uid);
            state.forget(self, kind, uid);
            state.unavailable.insert((kind, *uid))
        });
        let mut changed = vec![];
        let mut live = vec![];
        for (uid, mut row, raw) in updates {
            let key = (kind, uid);
            if state.jobs[&key].invalidated {
                continue;
            }
            if raw["online"].is_boolean() && !state.jobs[&key].newer_presence {
                live.push((uid, raw))
            }
            if kind == "groups" && !row.basic && row.members.is_none() {
                self.members_revoked(&uid);
            }
            if row.members_version.is_some() {
                // 事务完成后移动名单所有权，不在请求或事务期间复制、借出旧名单。
                row.members = state.cache.get_mut(&key).and_then(|old| old.members.take());
                row.basic = false;
            }
            self.avatar_source_changed(key, row.avatar.as_deref());
            state.cache(key, row);
            changed.push(uid);
        }
        drop(state);
        for (uid, v) in live {
            self.presence_event(kind, uid, v);
        }
        if !removed.is_empty() || !changed.is_empty() {
            self.emit(
                "profiles.changed",
                json!({"kind":kind,"ids":changed,"removed":removed}),
            );
        }
        Ok(())
    }
}
