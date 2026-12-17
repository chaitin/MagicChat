use super::*;
use store::sql;
impl Client {
    // 管理接口没有实体版本。只合并创建者看得到的公开字段，保留已确认的 V2 版本。
    pub(crate) async fn save_owned_app(&self, app_id: &str, card: Option<Value>) -> Result<()> {
        let uid = Id::parse(app_id)?;
        let key = ("apps", uid);
        let _guard = self.writer().await;
        let mut writes = Vec::new();
        let profile = if let Some(mut raw) = card {
            raw["version"] = json!(self
                .profiles
                .borrow()
                .cache
                .get(&key)
                .map_or(0, |v| v.version));
            let profile = Profile::parse("apps", &raw)?;
            profile.save("apps", uid, self.now.get(), &mut writes);
            if self.directory.snapshot.borrow().is_some() {
                for scope in ["app_ids", "owned_app_ids"] {
                    writes.push(sql(
                        "INSERT OR IGNORE INTO directory_entries(scope,id) VALUES(?,?)",
                        json!([scope, uid.blob()]),
                    ));
                }
            }
            Some(profile)
        } else {
            writes.push(sql("DELETE FROM apps WHERE id=?", json!([uid.blob()])));
            writes.push(directory::remove_entry("apps", &uid).unwrap());
            writes.push(cleanup::clear_marker("apps", uid));
            None
        };
        if let Err(code) = self.db(writes, true).await {
            if profile.is_none() {
                self.directory.removed("apps", &uid);
                self.failed_purge("apps", uid).await;
            } else {
                self.profiles
                    .borrow_mut()
                    .invalidate_scope(self, "apps", &uid);
            }
            return Err(code);
        }
        let mut state = self.profiles.borrow_mut();
        if let Some(profile) = profile {
            if let Some(job) = state.jobs.get_mut(&key) {
                job.superseded = true;
            }
            self.avatar_source_changed(key, profile.avatar.as_deref());
            state.cache(key, profile);
            state.recheck.remove(&key);
            self.directory.confirm_owned_app(uid);
            self.emit(
                "profiles.changed",
                json!({"kind":"apps","ids":[uid],"removed":[]}),
            );
        } else {
            self.directory.removed("apps", &uid);
            state.invalidate_scope(self, "apps", &uid);
            state.unavailable.insert(key);
            self.emit(
                "profiles.changed",
                json!({"kind":"apps","ids":[],"removed":[uid]}),
            );
        }
        Ok(())
    }
}
