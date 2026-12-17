mod changes;
use super::*;
use std::collections::BTreeSet;
use store::sql;

type Ids = BTreeSet<Id>;
const SCOPES: [&str; 5] = [
    "user_ids",
    "joined_group_ids",
    "public_group_ids",
    "app_ids",
    "owned_app_ids",
];

#[derive(Default, PartialEq, Eq)]
pub(super) struct Directory {
    pub users: Ids,
    pub joined: Ids,
    pub public: Ids,
    pub apps: Ids,
    pub owned: Ids,
}

impl Directory {
    pub(super) fn remove(&mut self, kind: &str, id: &Id) {
        match kind {
            "groups" => {
                self.joined.remove(id);
                self.public.remove(id);
            }
            "apps" => {
                self.apps.remove(id);
                self.owned.remove(id);
            }
            _ => {}
        }
    }
    fn entries(&mut self, scope: &str) -> Result<&mut Ids> {
        match scope {
            "user_ids" => Ok(&mut self.users),
            "joined_group_ids" => Ok(&mut self.joined),
            "public_group_ids" => Ok(&mut self.public),
            "app_ids" => Ok(&mut self.apps),
            "owned_app_ids" => Ok(&mut self.owned),
            _ => Err("bad_directory".into()),
        }
    }
    fn parse(data: &Value) -> Result<Self> {
        let mut out = Self::default();
        for scope in SCOPES {
            let ids = out.entries(scope)?;
            for raw in array(&data[scope])? {
                if !ids.insert(Id::read(raw)?) {
                    return Err("bad_directory".into());
                }
            }
        }
        if !out.owned.is_subset(&out.apps) {
            return Err("bad_directory".into());
        }
        Ok(out)
    }
    fn summary(&self) -> Value {
        json!({"userCount":self.users.len(),"groupCount":self.joined.union(&self.public).count(),
            "joinedGroupCount":self.joined.len(),"publicGroupCount":self.public.len(),
            "appCount":self.apps.len(),"ownedAppCount":self.owned.len()})
    }
    fn statements(&self) -> Vec<Value> {
        let mut s = vec![
            sql("DELETE FROM directory_entries WHERE scope NOT IN ('cleanup.groups','cleanup.apps')", json!([])),
            sql("INSERT OR IGNORE INTO directory_state VALUES(1)", json!([])),
        ];
        let sets = [
            &self.users,
            &self.joined,
            &self.public,
            &self.apps,
            &self.owned,
        ];
        for (scope, ids) in SCOPES.into_iter().zip(sets) {
            for chunk in ids.iter().collect::<Vec<_>>().chunks(400) {
                let args = chunk.iter().map(|k| k.blob()).collect();
                s.push(sql(
                    &format!(
                        "INSERT INTO directory_entries VALUES {}",
                        vec![format!("('{scope}',?)"); chunk.len()].join(",")
                    ),
                    Value::Array(args),
                ));
            }
        }
        // 退出公开群仍可看群名，不能继续读旧名单。用户不在目录中不影响按 ID 查看资料。
        s.push(sql(
            "DELETE FROM groups
             WHERE id NOT IN (SELECT id FROM directory_entries WHERE scope IN ('joined_group_ids','public_group_ids'))
                OR (json_type(data,'$.members') IS 'object' OR coalesce(json_extract(data,'$.basic'),0))
                    != (id IN (SELECT id FROM directory_entries WHERE scope='joined_group_ids'))", json!([]),
        ));
        s.push(sql(
            "DELETE FROM group_members WHERE group_id NOT IN (SELECT id FROM groups)",
            json!([]),
        ));
        s.push(sql("DELETE FROM apps WHERE id NOT IN (SELECT id FROM directory_entries WHERE scope='app_ids')",json!([])));
        s
    }
}

// 仅明确的权限丧失可在 refresh 之外缩小目录范围，不能据此发现新条目。
pub(super) fn remove_entry(kind: &str, id: &Id) -> Option<Value> {
    let scopes = match kind {
        "groups" => ["joined_group_ids", "public_group_ids"],
        "apps" => ["app_ids", "owned_app_ids"],
        _ => return None,
    };
    Some(sql(
        "DELETE FROM directory_entries WHERE scope IN (?,?) AND id=?",
        json!([scopes[0], scopes[1], id.blob()]),
    ))
}

#[derive(Default)]
pub(crate) struct DirectorySync {
    pub(super) snapshot: RefCell<Option<Directory>>,
    waiters: RefCell<Vec<oneshot::Sender<Result>>>,
    // 只在当前请求内保护被撤销的关系，不作为持久化游标。
    lost: RefCell<Directory>,
    // 与手动刷新重叠的本账号群命令，以已确认的单群结果为准。
    changes: RefCell<HashMap<Id, bool>>,
    owned_changes: RefCell<Ids>,
}
impl Client {
    pub(crate) async fn restore_directory(&self) -> Result<()> {
        if self
            .rows("SELECT singleton FROM directory_state", json!([]))
            .await?
            .is_empty()
        {
            return Ok(());
        }
        let mut d = Directory::default();
        for row in self
            .rows(
                "SELECT scope,id FROM directory_entries
                 WHERE scope NOT IN ('cleanup.groups','cleanup.apps')
                   AND NOT (scope='joined_group_ids' AND id IN (
                       SELECT id FROM directory_entries WHERE scope='cleanup.groups'
                   ))",
                json!([]),
            )
            .await?
        {
            d.entries(&text(&row, "scope")?)?
                .insert(Id::read(&row["id"])?);
        }
        self.directory.snapshot.replace(Some(d));
        Ok(())
    }
    pub(crate) fn directory_summary(&self) -> Result {
        self.directory
            .snapshot
            .borrow()
            .as_ref()
            .map(Directory::summary)
            .ok_or("directory_not_ready".into())
    }
    // 仅显式 refresh 发起请求，所有并发调用共享相同的成功或失败结果。
    pub(crate) async fn refresh_directory(&self) -> Result {
        let (tx, rx) = oneshot::channel();
        let first = {
            let mut q = self.directory.waiters.borrow_mut();
            q.push(tx);
            q.len() == 1
        };
        if first {
            let result = self.fetch_directory().await;
            if result.is_ok() {
                // 即使目录 ID 不变，重连后的实体仍可能需要按版本校准。
                self.emit("contacts.refreshed", Value::Null);
            }
            self.directory.lost.take();
            self.directory.changes.take();
            self.directory.owned_changes.take();
            for waiter in self.directory.waiters.take() {
                let _ = waiter.send(result.clone());
            }
        }
        rx.await.map_err(|_| "closed".to_owned())?
    }
    async fn fetch_directory(&self) -> Result {
        let data = self
            .http("GET", "/v2/sync/contacts", Value::Null, self.priority)
            .await?;
        let mut next = Directory::parse(&data)?;
        // 模式由本次服务端读视图决定，不能根据缓存中的人数推断。
        let refreshed = |directory: &Directory| {
            let mut summary = directory.summary();
            if let Some(mode @ ("friends" | "organization")) = data["directory_mode"].as_str() {
                summary["directoryMode"] = json!(mode);
            }
            summary
        };
        let _guard = self.writer().await;
        if !self.ready.get() || !self.online.get() {
            return Err("offline".into());
        }
        self.directory.protect(&mut next);
        let changes = {
            let snap = self.directory.snapshot.borrow();
            let initial = snap.is_none();
            let empty = Directory::default();
            let old = snap.as_ref().unwrap_or(&empty);
            if !initial && old == &next {
                return Ok(refreshed(&next));
            }
            json!({"initial":initial,
                "users":old.users.symmetric_difference(&next.users).collect::<Vec<_>>(),
                "groups":old.joined.symmetric_difference(&next.joined)
                    .chain(old.public.symmetric_difference(&next.public)).collect::<BTreeSet<_>>(),
                "apps":old.apps.symmetric_difference(&next.apps)
                    .chain(old.owned.symmetric_difference(&next.owned)).collect::<BTreeSet<_>>()})
        };
        let mut writes = next.statements();
        let revoked = self.append_revoked_history(
            self.directory
                .snapshot
                .borrow()
                .iter()
                .flat_map(|old| old.joined.difference(&next.joined))
                .copied(),
            &mut writes,
        );
        if let Err(code) = self.db(writes, true).await {
            // 只隔离本次有效快照明确撤销的访问权。其他条目沿用上次成功的目录。
            let lost = {
                let snapshot = self.directory.snapshot.borrow();
                snapshot
                    .as_ref()
                    .map(|old| {
                        let groups = old
                            .joined
                            .difference(&next.joined)
                            .map(|id| ("groups", *id));
                        let apps = old.apps.difference(&next.apps).map(|id| ("apps", *id));
                        groups.chain(apps).collect::<Vec<_>>()
                    })
                    .unwrap_or_default()
            };
            for (kind, id) in lost {
                self.failed_purge(kind, id).await;
            }
            return Err(code);
        }
        self.invalidate_history(&revoked);
        // Host 写入期间收到的退群事件也不能让内存短暂复活旧关系。清理事务由该事件排队执行。
        self.directory.protect(&mut next);
        let summary = refreshed(&next);
        if let Some(previous) = self.directory.snapshot.borrow().as_ref() {
            for id in previous.joined.difference(&next.joined) {
                self.emit("members.revoked", json!({"groupId":id}));
            }
        }
        self.profiles.borrow_mut().apply_directory(
            self,
            &next,
            self.directory.snapshot.borrow().as_ref(),
        );
        self.directory.snapshot.replace(Some(next));
        self.emit("contacts.changed", changes);
        Ok(summary)
    }
}

#[test]
fn directory_requires_complete_sets() {
    let mut snapshot =
        json!({"user_ids":[],"joined_group_ids":[],"public_group_ids":[],"app_ids":[]});
    assert!(Directory::parse(&snapshot).is_err());
    snapshot["owned_app_ids"] = json!([]);
    assert!(Directory::parse(&snapshot).is_ok());
    snapshot["owned_app_ids"] = json!(["aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"]);
    assert!(Directory::parse(&snapshot).is_err());
}
