//! 单账号的资料缓存、版本及瞬时在线状态。加载调度和响应合并由子模块负责。
mod loader;
mod owned_app;
mod resolve;
mod restore;

use super::*;
use futures::future::join_all;
use model::{Presence, Profile};
use serde::Deserialize;

pub(super) type Key = (&'static str, Id);
#[derive(Clone, Copy, Default)]
pub(crate) struct LoadOptions {
    pub(super) refresh: bool,
    pub(super) full: bool,
    pub(super) basic: bool,
    pub(super) presence_request: Option<u64>,
}
impl LoadOptions {
    pub(super) const CARD: Self = Self {
        basic: true,
        refresh: false,
        full: false,
        presence_request: None,
    };
    pub(crate) const FULL: Self = Self {
        basic: false,
        refresh: true,
        full: true,
        presence_request: None,
    };
}

#[derive(Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord)]
enum Freshness {
    #[default]
    Cached,
    Conditional,
    Full,
}

#[derive(Default)]
struct Load {
    priority: usize,
    required: Freshness,
    needs_members: bool,
    basic_sent: bool,
    running: bool,
    served: Freshness,
    invalidated: bool,
    superseded: bool,
    newer_presence: bool,
    // 仅在线补查关联桥接请求 ID。普通资料读取保持共享任务原有的完成语义。
    waiters: Vec<(Option<u64>, oneshot::Sender<Result<bool>>)>,
}
#[derive(Default)]
pub(crate) struct Profiles {
    pub(super) cache: HashMap<Key, Profile>,
    pub(super) presence: HashMap<Key, Presence>,
    jobs: HashMap<Key, Load>,
    timers: HashSet<(&'static str, usize)>,
    pub versions: HashMap<Key, i64>,
    recheck: HashSet<Key>,
    // 仅标识本地连接周期，不参与目录或实体的持久化版本。
    validation_epoch: u64,
    // 订阅重读不可见的群成员时，同一个 removed 不应反复触发下一次查询。
    unavailable: HashSet<Key>,
}
impl Profiles {
    pub(super) fn confirm_account(&mut self, uid: Id, profile: Profile) {
        let key = ("users", uid);
        if let Some(job) = self.jobs.get_mut(&key) {
            job.superseded = true;
        }
        self.cache(key, profile);
        self.recheck.remove(&key);
    }
    pub(super) fn apply_directory(
        &mut self,
        client: &Client,
        d: &directory::Directory,
        previous: Option<&directory::Directory>,
    ) {
        // 同一次刷新中只使失权或成员范围变化的 ID 失效，不波及同批其他实体。
        let affected = self
            .cache
            .keys()
            .chain(self.jobs.keys())
            .filter(|key| {
                let (kind, id) = key;
                match *kind {
                    "apps" => !d.apps.contains(id),
                    "groups" => {
                        let joined = d.joined.contains(id);
                        (!joined && !d.public.contains(id))
                            || self
                                .cache
                                .get(*key)
                                .is_some_and(|g| (g.members.is_some() || g.basic) != joined)
                            || previous.is_some_and(|old| old.joined.contains(id) != joined)
                    }
                    _ => false,
                }
            })
            .cloned()
            .collect::<HashSet<_>>();
        for (kind, id) in affected {
            self.invalidate_scope(client, kind, &id)
        }
    }
    fn forget(&mut self, client: &Client, kind: &'static str, id: &Id) {
        let key = (kind, *id);
        self.cache.remove(&key);
        client.avatar_source_changed(key, None);
        if self.presence.remove(&key).is_some() {
            client.emit("presence.changed",json!({"kind":kind.trim_end_matches('s'),"id":id,"online":null,"last_online_at":null}));
        }
        self.recheck.remove(&key);
    }
    fn cache(&mut self, key: Key, value: Profile) {
        self.unavailable.remove(&key);
        self.cache.insert(key, value);
    }
    pub fn mark_for_validation(&mut self) {
        self.validation_epoch += 1;
        self.recheck.extend(self.cache.keys().cloned());
    }
    pub(super) fn needs_profile(&self, key: &Key) -> bool {
        !self.cache.contains_key(key) || self.recheck.contains(key)
    }
    pub fn invalidate_scope(&mut self, client: &Client, kind: &'static str, id: &Id) {
        self.forget(client, kind, id);
        if let Some(job) = self.jobs.get_mut(&(kind, *id)) {
            job.invalidated = true;
        }
    }
}
pub(super) fn limit(kind: &str) -> usize {
    match kind {
        "users" => 500,
        "apps" => 100,
        _ => 30,
    }
}
pub(super) fn kind_of(kind: &str) -> Result<&'static str> {
    match kind {
        "users" | "user" => Ok("users"),
        "apps" | "app" => Ok("apps"),
        "groups" | "group" => Ok("groups"),
        _ => Err("invalid_kind".into()),
    }
}

impl Client {
    pub(crate) fn reset_presence(&self) {
        let mut store = self.profiles.borrow_mut();
        for job in store.jobs.values_mut() {
            job.newer_presence = true;
        }
        if !store.presence.is_empty() {
            store.presence.clear();
            self.emit("presence.reset", Value::Null);
        }
    }
    pub(crate) fn presence_event(&self, kind: &'static str, uid: Id, data: &Value) {
        let Ok(value) = Presence::deserialize(data) else {
            return;
        };
        let mut store = self.profiles.borrow_mut();
        let key = (kind, uid);
        if let Some(job) = store.jobs.get_mut(&key) {
            job.newer_presence = true;
        }
        if store.presence.get(&key) != Some(&value) {
            self.emit(
                "presence.changed",
                json!({
                    "kind":kind.trim_end_matches('s'), "id":uid,
                    "online":value.online, "last_online_at":value.last_online_at
                }),
            );
            store.presence.insert(key, value);
        }
    }
    pub(crate) fn observe_version(&self, kind: &str, uid: String, ver: i64) {
        let Ok(kind) = kind_of(kind) else { return };
        let Ok(uid) = Id::parse(&uid) else { return };
        let key = (kind, uid);
        let mut state = self.profiles.borrow_mut();
        if state.versions.get(&key).is_some_and(|v| *v >= ver) {
            return;
        }
        state.versions.insert(key, ver);
        if state
            .cache
            .get(&key)
            .is_some_and(|profile| profile.version < ver)
        {
            state.recheck.insert(key);
        }
    }
    pub(crate) async fn profiles_query(
        &self,
        op: &str,
        a: &Value,
        p: usize,
        request: u64,
    ) -> Result {
        if op == "presence.get" {
            let key = (kind_of(&text(a, "kind")?)?, Id::read(&a["id"])?);
            // 仅订阅补查允许联网。资料版本不包含在线状态，条件请求的 unchanged 不能补齐它。
            // 复用资料队列按 ID 去重、分批及防止旧回执覆盖实时事件，桥上只返回在线字段。
            if a["fillMissing"] == true
                && matches!(key.0, "users" | "apps")
                && self.online.get()
                && !self.profiles.borrow().presence.contains_key(&key)
            {
                self.load_profile(
                    key.0,
                    key.1,
                    p,
                    LoadOptions {
                        presence_request: Some(request),
                        ..LoadOptions::FULL
                    },
                )
                .await?;
            }
            return Ok(self
                .profiles
                .borrow()
                .presence
                .get(&key)
                .map(|v| json!(v))
                .unwrap_or(json!({"online":null})));
        }
        let kind = kind_of(op)?;
        let ids = array(&a["ids"])?;
        if ids.is_empty() || ids.len() > 5000 {
            return Err("invalid_batch".into());
        }
        let keys = ids.iter().map(Id::read).collect::<Result<Vec<_>>>()?;
        let options = LoadOptions {
            refresh: a["refresh"] == true,
            full: a["full"] == true,
            ..Default::default()
        };
        let results = join_all(
            keys.iter()
                .copied()
                .map(|id| self.load_profile(kind, id, p, options)),
        )
        .await;
        // 加载阶段不持有可返回的资料副本。待最慢的请求完成后，用同一个内存读视图装配。
        let state = self.profiles.borrow();
        let account = Id::parse(&self.account.borrow())?;
        let directory = self.directory.snapshot.borrow();
        let mut values = Vec::with_capacity(keys.len());
        for (uid, loaded) in keys.into_iter().zip(results) {
            if !loaded? {
                if ids.len() == 1 && a["batch"] != true {
                    return Err("stale_profile".into());
                }
                values.push(Value::Null);
                continue;
            }
            let Some(current) = state.cache.get(&(kind, uid)) else {
                values.push(Value::Null);
                continue;
            };
            let mut row = current.detail(kind, uid, account);
            if kind == "users" {
                if let Some(d) = directory.as_ref() {
                    row["inDirectory"] = json!(d.users.contains(&uid));
                }
            }
            values.push(row);
        }
        Ok(Value::Array(values))
    }
}
