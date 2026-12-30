use super::*;
use futures::future::join_all;
use profiles::Key;

fn key(value: &Value) -> Option<Key> {
    let kind = profiles::kind_of(value["type"].as_str()?).ok()?;
    Some((kind, Id::read(&value["id"]).ok()?))
}
impl Profiles {
    pub(crate) fn cached_name(&self, kind: &str, uid: &str) -> Option<String> {
        let key = (profiles::kind_of(kind).ok()?, Id::parse(uid).ok()?);
        let profile = self.cache.get(&key)?;
        let value = profile
            .nickname
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&profile.name)
            .trim();
        (!value.is_empty() && !value.eq_ignore_ascii_case(uid)).then(|| value.to_owned())
    }
    pub(crate) fn mention_name(&self, kind: &str, uid: &str) -> String {
        self.cached_name(kind, uid)
            .unwrap_or_else(|| if kind == "app" { "应用" } else { "用户" }.into())
    }
}
impl Client {
    // 表情回应接口只返回类型与 ID，复用原有的资料加载窗口。
    pub(crate) async fn reaction_profiles(&self, users: &mut [Value]) {
        for batch in users.chunks_mut(500) {
            let keys = batch
                .iter()
                .filter(|v| !v["name"].is_string())
                .filter_map(|v| {
                    Some((
                        if v["type"] == "app" { "apps" } else { "users" },
                        Id::read(&v["id"]).ok()?,
                    ))
                })
                .collect::<HashSet<_>>();
            join_all(keys.into_iter().map(|(kind, id)| {
                self.load_profile(kind, id, self.priority, LoadOptions::default())
            }))
            .await;
            let state = self.profiles.borrow();
            for user in batch {
                let kind = if user["type"] == "app" {
                    "apps"
                } else {
                    "users"
                };
                if let Ok(uid) = Id::read(&user["id"]) {
                    if let Some(profile) = state.cache.get(&(kind, uid)) {
                        user["profile"] = profile.linked((kind, uid));
                    }
                }
                if !user["name"].is_string() {
                    user["name"] = json!(user["profile"]["name"].as_str().unwrap_or_default());
                }
            }
        }
    }
    // 不枚举通讯录，也不为会话列表加载群名单。
    pub(crate) async fn hydrate_cards(&self, ids: &[String], target: Option<&Value>) -> bool {
        if !self.online.get() || ids.is_empty() {
            return false;
        }
        let targets = target.map(|v| {
            v.as_array()
                .into_iter()
                .flatten()
                .filter_map(key)
                .collect::<HashSet<_>>()
        });
        if targets.as_ref().is_some_and(HashSet::is_empty) {
            return false;
        }
        let keys = {
            let store = self.conversations.borrow();
            let profiles = self.profiles.borrow();
            let mut keys = HashSet::new();
            for id in ids {
                if let Some(v) = store.data.get(id) {
                    let entity = v["parent_conversation_id"]
                        .as_str()
                        .and_then(|id| store.data.get(id))
                        .unwrap_or(v);
                    for k in [key(&entity["entity"]), key(&v["lastMessage"]["sender"])]
                        .into_iter()
                        .flatten()
                    {
                        if profiles.needs_profile(&k)
                            && targets.as_ref().is_none_or(|set| set.contains(&k))
                        {
                            keys.insert(k);
                        }
                    }
                }
            }
            keys.into_iter().collect::<Vec<_>>()
        };
        for batch in keys.chunks(500) {
            let result =
                join_all(batch.iter().map(|&(kind, id)| {
                    self.load_profile(kind, id, self.priority, LoadOptions::CARD)
                }))
                .await;
            if let Some(code) = result.into_iter().find_map(Result::err) {
                self.emit("contacts.failed", json!({"code":code}));
            }
        }
        !keys.is_empty()
    }
}
impl Profiles {
    pub(crate) fn linked_profile(&self, identity: &Value) -> Option<Value> {
        let k = key(identity)?;
        self.cache.get(&k).map(|v| v.linked(k))
    }
    pub(crate) fn decorate(&self, row: &mut Value, entity: &Value) {
        if let Some(k) = key(entity) {
            if let Some(profile) = self.cache.get(&k) {
                row["entityProfile"] = profile.linked(k);
                if row.get("name").is_none() && row["type"] != "topic" {
                    row["name"] = json!(profile.name);
                }
                if row.get("avatar").is_none() {
                    row["avatar"] = json!(profile.avatar);
                }
                if k.0 == "groups" {
                    row["memberCount"] = profile.summary(k.0, k.1)["memberCount"].clone();
                }
            } else {
                row["profilePending"] = json!(true);
            }
        }
        if let Some(profile) = self.linked_profile(&row["lastMessage"]["sender"]) {
            if row["lastMessage"]["senderName"].is_null() {
                row["lastMessage"]["senderName"] = profile["name"].clone();
            }
            row["lastMessage"]["senderProfile"] = profile;
        }
    }
}
