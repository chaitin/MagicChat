use super::*;
use futures::future::join_all;
use profiles::Key;

struct Candidate {
    key: Key,
    role: Option<&'static str>,
}

fn option<'a>(a: &'a Value, name: &str, default: &'a str, allowed: &[&str]) -> Result<&'a str> {
    let value = match a.get(name) {
        None => default,
        Some(v) => v.as_str().ok_or("invalid_query")?,
    };
    if !allowed.contains(&value) {
        return Err("invalid_query".into());
    }
    Ok(value)
}

impl Profiles {
    fn members(&self, gid: Id, a: &Value) -> Result<Vec<Candidate>> {
        let role = option(a, "role", "all", &["all", "owner", "admin", "member"])?;
        let ty = option(a, "type", "all", &["all", "user", "app"])?;
        let g = self
            .cache
            .get(&("groups", gid))
            .ok_or("group_unavailable")?;
        let roster = g.members.as_ref().ok_or("not_joined")?;
        let mut result = Vec::new();
        for (t, r, ids) in roster.lists() {
            if (ty != "all" && ty != t) || (role != "all" && role != r) {
                continue;
            }
            let kind = if t == "user" { "users" } else { "apps" };
            result.extend(ids.iter().map(|&uid| Candidate {
                key: (kind, uid),
                role: Some(r),
            }));
        }
        Ok(result)
    }
}

impl directory::Directory {
    fn candidates(&self, kind: &str, a: &Value) -> Result<Vec<Candidate>> {
        let mut rows = vec![];
        let mut add = |kind, id: &Id| {
            rows.push(Candidate {
                key: (kind, *id),
                role: None,
            })
        };
        if matches!(kind, "users" | "all") {
            for id in &self.users {
                add("users", id)
            }
        }
        if matches!(kind, "groups" | "all") {
            let visibility = option(a, "visibility", "all", &["all", "public", "private"])?;
            for id in self.joined.union(&self.public) {
                if a["joined"]
                    .as_bool()
                    .is_some_and(|v| v != self.joined.contains(id))
                {
                    continue;
                }
                if visibility != "all" && (visibility == "public") != self.public.contains(id) {
                    continue;
                }
                add("groups", id);
            }
        }
        if matches!(kind, "apps" | "all") {
            let owner = option(a, "owner", "all", &["all", "me", "system", "others"])?;
            for id in &self.apps {
                if owner != "all" && (owner == "me") != self.owned.contains(id) {
                    continue;
                }
                add("apps", id);
            }
        }
        Ok(rows)
    }
}

impl Client {
    // 不复制成员名单到群列表，只有详情和成员查询才访问它。
    fn contact_row(
        &self,
        state: &Profiles,
        entry: &Candidate,
        d: Option<&directory::Directory>,
    ) -> Value {
        let (kind, id) = &entry.key;
        let mut row = if let Some(profile) = state.cache.get(&entry.key) {
            profile.summary(kind, *id)
        } else {
            json!({"id":id,"name":"","pending":true})
        };
        row["type"] = json!(kind.trim_end_matches('s'));
        if let Some(role) = entry.role {
            row["role"] = json!(role)
        }
        if *kind == "groups" {
            if let Some(d) = d {
                row["joined"] = json!(d.joined.contains(id));
                row["visibility"] = json!(if d.public.contains(id) {
                    "public"
                } else {
                    "private"
                });
            }
        }
        row
    }
    fn candidates(&self, kind: &str, gid: Option<Id>, a: &Value) -> Result<Vec<Candidate>> {
        if let Some(group) = gid {
            return self.profiles.borrow().members(group, a);
        }
        self.directory
            .snapshot
            .borrow()
            .as_ref()
            .ok_or("directory_not_ready")?
            .candidates(kind, a)
    }
    pub(crate) async fn list_contacts(&self, a: &Value) -> Result {
        let kind = option(
            a,
            "kind",
            "all",
            &["users", "groups", "apps", "members", "all"],
        )?;
        let sort = option(a, "sort", "name", &["name", "id"])?;
        let keyword = a["keyword"].as_str().unwrap_or("").trim().to_lowercase();
        // 首次订阅和主动刷新允许校准整个查询。增量通知仅校准明确失效的实体；
        // 空集合表示资料已落库，重读内存即可。
        let targets = a
            .get("targets")
            .map(|v| {
                array(v)?
                    .iter()
                    .map(|target| {
                        Ok((
                            profiles::kind_of(&text(target, "kind")?)?,
                            Id::read(&target["id"])?,
                        ))
                    })
                    .collect::<Result<HashSet<_>>>()
            })
            .transpose()?;
        let selected = |key: &Key| targets.as_ref().is_none_or(|set| set.contains(key));
        let gid = if kind == "members" {
            let key = Id::read(&a["groupId"])?;
            let group = ("groups", key);
            let missing = {
                let state = self.profiles.borrow();
                selected(&group)
                    && (state.cache.get(&group).is_none_or(|v| v.basic)
                        || (self.online.get()
                            && (state.needs_profile(&group)
                                || state.cache.get(&group).is_some_and(|v| v.needs_details()))))
            };
            if missing {
                self.load_profile("groups", key, self.priority, LoadOptions::default())
                    .await?;
            }
            Some(key)
        } else {
            None
        };
        let mut entries = self.candidates(kind, gid, a)?;
        if self.online.get() && targets.as_ref().is_none_or(|set| !set.is_empty()) {
            let needed = {
                let state = self.profiles.borrow();
                entries
                    .iter()
                    .filter(|e| selected(&e.key) && state.needs_profile(&e.key))
                    .map(|e| e.key)
                    .collect::<Vec<_>>()
            };
            if !needed.is_empty() {
                // 只在内核内分批，不能在补齐资料和排序前按 ID 截取一页。
                self.fill_profiles(&needed).await;
                entries = self.candidates(kind, gid, a)?;
            }
        }
        let state = self.profiles.borrow();
        let snapshot = self.directory.snapshot.borrow();
        let mut matches = vec![];
        for e in entries {
            let profile = state.cache.get(&e.key);
            if e.key.0 == "apps" && matches!(a["owner"].as_str(), Some("system" | "others")) {
                let Some(app) = profile else { continue };
                if (a["owner"] == "system") != app.creator_user_id.is_none() {
                    continue;
                }
            }
            if !keyword.is_empty() && !profile.is_some_and(|v| v.matches(&keyword)) {
                continue;
            }
            let label = if sort == "name" {
                profile.map(|v| v.name.to_lowercase())
            } else {
                None
            };
            matches.push((label, e));
        }
        matches.sort_unstable_by(|(a, x), (b, y)| {
            a.is_none()
                .cmp(&b.is_none())
                .then_with(|| a.cmp(b))
                .then_with(|| x.key.cmp(&y.key))
        });
        Ok(Value::Array(
            matches
                .into_iter()
                .map(|(_, e)| self.contact_row(&state, &e, snapshot.as_ref()))
                .collect(),
        ))
    }
    async fn fill_profiles(&self, keys: &[Key]) {
        for batch in keys.chunks(500) {
            if !self.ready.get() || !self.online.get() {
                break;
            }
            let results = join_all(batch.iter().map(|(kind, id)| {
                self.load_profile(kind, *id, self.priority, LoadOptions::default())
            }))
            .await;
            if let Some(code) = results.into_iter().find_map(Result::err) {
                self.emit("contacts.failed", json!({"code":code}));
            }
        }
    }
}
