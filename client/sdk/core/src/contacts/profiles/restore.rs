use super::*;
use store::decode;
impl Client {
    // 启动时分块还原资料与名单，避免一次将大群的所有 SQL 行跨宿主复制。
    pub(crate) async fn restore_profiles(&self) -> Result<()> {
        let blocked = self.recover_purges().await?;
        for kind in ["users", "apps", "groups"] {
            let mut cursor = json!("");
            loop {
                let rows = self
                    .rows(
                        &format!("SELECT id,data FROM {kind} WHERE id>? ORDER BY id LIMIT 500"),
                        json!([cursor]),
                    )
                    .await?;
                let count = rows.len();
                let mut state = self.profiles.borrow_mut();
                for row in rows {
                    let uid = Id::read(&row["id"])?;
                    cursor = uid.blob();
                    if blocked.contains(&(kind, uid)) {
                        continue;
                    }
                    state.cache((kind, uid), Profile::restore(kind, &decode(&row)?)?);
                }
                if count < 500 {
                    break;
                }
            }
        }
        let mut cursor = json!(["", "", ""]);
        loop {
            let rows = self
                .rows(
                    "SELECT group_id, member_type, member_id, role FROM group_members
                 WHERE (group_id,member_type,member_id)>(?,?,?)
                 ORDER BY group_id,member_type,member_id LIMIT 2000",
                    cursor,
                )
                .await?;
            let count = rows.len();
            let Some(last) = rows.last() else { break };
            cursor = json!([
                Id::read(&last["group_id"])?.blob(),
                last["member_type"],
                Id::read(&last["member_id"])?.blob()
            ]);
            let mut state = self.profiles.borrow_mut();
            for row in rows {
                let key = ("groups", Id::read(&row["group_id"])?);
                if blocked.contains(&key) {
                    continue;
                }
                let group = state.cache.get_mut(&key).ok_or("bad_row")?;
                group.members.as_mut().ok_or("bad_row")?.push(
                    row["member_type"].as_str().ok_or("bad_row")?,
                    row["role"].as_str().ok_or("bad_row")?,
                    Id::read(&row["member_id"])?,
                )?;
            }
            if count < 2000 {
                break;
            }
        }
        Ok(())
    }
}
