//! 目录刷新期间的增量变更。单项管理操作不能把目录误标为已完整初始化。
use super::*;
impl DirectorySync {
    // 已确认的管理写入优先于更早发出的目录快照，但不把单项创建视为完整目录。
    pub(in crate::contacts) fn confirm_owned_app(&self, uid: Id) {
        if !self.waiters.borrow().is_empty() {
            self.lost.borrow_mut().apps.remove(&uid);
            self.owned_changes.borrow_mut().insert(uid);
        }
        if let Some(d) = self.snapshot.borrow_mut().as_mut() {
            d.apps.insert(uid);
            d.owned.insert(uid);
        }
    }
    pub(crate) fn left_group(&self, id: &Id) {
        self.changes.borrow_mut().remove(id);
        if !self.waiters.borrow().is_empty() {
            self.lost.borrow_mut().joined.insert(*id);
        }
        if let Some(snapshot) = self.snapshot.borrow_mut().as_mut() {
            snapshot.joined.remove(id);
        }
    }
    pub(in crate::contacts) fn removed(&self, kind: &str, id: &Id) {
        if !self.waiters.borrow().is_empty() {
            let mut lost = self.lost.borrow_mut();
            match kind {
                "groups" => {
                    lost.joined.insert(*id);
                    lost.public.insert(*id);
                }
                "apps" => {
                    self.owned_changes.borrow_mut().remove(id);
                    lost.apps.insert(*id);
                }
                _ => {}
            }
        }
        if let Some(snapshot) = self.snapshot.borrow_mut().as_mut() {
            snapshot.remove(kind, id)
        }
    }
    pub(super) fn protect(&self, next: &mut Directory) {
        let lost = self.lost.borrow();
        for id in &lost.joined {
            next.joined.remove(id);
        }
        for id in &lost.public {
            next.public.remove(id);
        }
        for id in &lost.apps {
            next.remove("apps", id);
        }
        for &id in self.owned_changes.borrow().iter() {
            next.apps.insert(id);
            next.owned.insert(id);
        }
        for (&id, &public) in self.changes.borrow().iter() {
            next.joined.insert(id);
            if public {
                next.public.insert(id);
            } else {
                next.public.remove(&id);
            }
        }
    }
}
impl Client {
    pub(crate) fn group_visibility(&self, uid: Id) -> Result<bool> {
        let store = self.profiles.borrow();
        let g = store
            .cache
            .get(&("groups", uid))
            .filter(|g| g.members.is_some())
            .ok_or("not_joined")?;
        Ok(g.visibility.as_deref() == Some("public"))
    }
    pub(crate) async fn set_group_entry(&self, uid: Id, public: Option<bool>) -> Result<()> {
        let _guard = self.writer().await;
        if public.is_some() {
            self.group_visibility(uid)?;
        }
        let mut writes = vec![remove_entry("groups", &uid).unwrap()];
        if let Some(public) = public {
            writes.push(sql(
                "INSERT INTO directory_entries VALUES('joined_group_ids',?)",
                json!([uid.blob()]),
            ));
            if public {
                writes.push(sql(
                    "INSERT INTO directory_entries VALUES('public_group_ids',?)",
                    json!([uid.blob()]),
                ));
            }
        }
        if self.directory.snapshot.borrow().is_some() {
            self.db(writes, true).await?;
        }
        if let Some(public) = public {
            self.group_visibility(uid)?;
            if !self.directory.waiters.borrow().is_empty() {
                self.directory.changes.borrow_mut().insert(uid, public);
            }
            if let Some(d) = self.directory.snapshot.borrow_mut().as_mut() {
                d.joined.insert(uid);
                if public {
                    d.public.insert(uid);
                } else {
                    d.public.remove(&uid);
                }
            }
        } else {
            self.directory.removed("groups", &uid);
        }
        Ok(())
    }
    pub(crate) fn members_revoked(&self, id: &Id) {
        self.directory.left_group(id);
        self.emit("members.revoked", json!({"groupId":id}));
    }
}
