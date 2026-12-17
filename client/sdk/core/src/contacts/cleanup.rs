use super::*;
use profiles::Key;
use store::sql;

// 内部 scope 只记录尚未清理的 ID，不参与目录替换或查询，也不改变 v3 表结构。
fn scope(kind: &str) -> &'static str {
    match kind {
        "groups" => "cleanup.groups",
        "apps" => "cleanup.apps",
        _ => unreachable!("只有群和应用有受限资料"),
    }
}

pub(super) fn clear_marker(kind: &str, uid: Id) -> Value {
    sql(
        "DELETE FROM directory_entries WHERE scope=? AND id=?",
        json!([scope(kind), uid.blob()]),
    )
}

impl Client {
    async fn mark_purge(&self, kind: &str, uid: Id) -> Result<()> {
        self.db(
            vec![sql(
                "INSERT OR IGNORE INTO directory_entries(scope,id) VALUES(?,?)",
                json!([scope(kind), uid.blob()]),
            )],
            true,
        )
        .await?;
        Ok(())
    }
    // 调用者持有业务写入许可。删除与移除标记必须在同一事务中成功。
    async fn purge_profile(&self, kind: &'static str, uid: Id) -> Result<()> {
        let mut writes = vec![sql(
            &format!("DELETE FROM {kind} WHERE id=?"),
            json!([uid.blob()]),
        )];
        if kind == "groups" {
            writes.push(sql(
                "DELETE FROM group_members WHERE group_id=?",
                json!([uid.blob()]),
            ));
            writes.push(sql(
                "DELETE FROM directory_entries WHERE scope='joined_group_ids' AND id=?",
                json!([uid.blob()]),
            ));
        }
        writes.push(clear_marker(kind, uid));
        self.db(writes, true).await?;
        Ok(())
    }

    pub(super) async fn recover_purges(&self) -> Result<HashSet<Key>> {
        let mut blocked = HashSet::new();
        let pending=self.rows(
            "SELECT scope,id FROM directory_entries WHERE scope IN ('cleanup.groups','cleanup.apps')",
            json!([]),
        ).await?;
        for row in pending {
            let kind = if row["scope"] == "cleanup.groups" {
                "groups"
            } else {
                "apps"
            };
            let uid = Id::read(&row["id"])?;
            if let Err(code) = self.purge_profile(kind, uid).await {
                blocked.insert((kind, uid));
                self.emit("sync.failed", json!({"code":code,"scope":kind,"id":uid}));
                self.retry_purge(kind, uid, true);
            }
        }
        Ok(blocked)
    }

    fn retry_purge(&self, kind: &'static str, uid: Id, mut marked: bool) {
        let c = self.at(LOW);
        self.spawn(async move {
            let mut delay = 250;
            loop {
                if c.io("delay", json!(delay)).await.is_err() {
                    return;
                }
                let _guard = c.writer().await;
                // 新授权资料与旧标记在同一事务更新，迟到的重试不能删掉新资料。
                if c.profiles.borrow().cache.contains_key(&(kind, uid)) {
                    return;
                }
                if !marked {
                    marked = c.mark_purge(kind, uid).await.is_ok()
                }
                if c.purge_profile(kind, uid).await.is_ok() {
                    c.emit("profiles.cleaned", json!({"scope":kind,"id":uid}));
                    return;
                }
                delay = (delay * 2).min(30000);
            }
        });
    }

    fn block_profile(&self, kind: &'static str, uid: Id) {
        self.profiles
            .borrow_mut()
            .invalidate_scope(self, kind, &uid);
        if kind == "groups" {
            self.members_revoked(&uid);
        }
    }

    // 资料校准和会话同步已经拿到明确的撤权结论，不能因原事务失败继续信任缓存。
    // 调用方已持有 writer，重试在释放许可后异步执行。
    pub(crate) async fn failed_purge(&self, kind: &'static str, uid: Id) {
        self.block_profile(kind, uid);
        if kind == "groups" {
            self.block_group_history(&uid.to_string());
        }
        let marked = self.mark_purge(kind, uid).await.is_ok();
        if kind == "groups" && !self.isolate_history(uid, marked).await {
            return;
        }
        self.emit(
            "sync.failed",
            json!({"scope":kind,"id":uid,"code":"storage","marked":marked}),
        );
        self.retry_purge(kind, uid, marked);
    }

    async fn isolate_history(&self, uid: Id, marked: bool) -> bool {
        if let Err(code) = self.purge_group_history(&uid.to_string()).await {
            // 保留失效标记；本地存储不足以安全隔离时停止实例，重启先重做清理。
            self.ready.set(false);
            self.set_online(false);
            self.emit(
                "sync.failed",
                json!({"code":code,"scope":"history","id":uid,"marked":marked}),
            );
            return false;
        }
        true
    }

    pub(crate) fn invalidate_access(&self, kind: &'static str, uid: Id) {
        if kind == "groups" {
            self.block_group_history(&uid.to_string());
        }
        self.block_profile(kind, uid);
        let c = self.clone();
        self.spawn(async move {
            let _guard = c.writer().await;
            // 先独立提交失效标记。即使物理删除回滚，重启也不会装载旧资料。
            let marked = c.mark_purge(kind, uid).await.is_ok();
            if kind == "groups" && !c.isolate_history(uid, marked).await {
                return;
            }
            if let Err(code) = c.purge_profile(kind, uid).await {
                c.emit(
                    "sync.failed",
                    json!({"code":code,"scope":kind,"id":uid,"marked":marked}),
                );
                c.retry_purge(kind, uid, marked);
            }
            c.emit("profiles.invalidated", json!({"scope":kind,"id":uid}));
        });
    }
}
