use super::*;
use store::sql;
mod download;
mod lifecycle;
mod storage;
mod upload;
type URLWaiter = (String, oneshot::Sender<Result>);

#[derive(Default)]
struct Holds {
    legacy: usize,
    leases: HashSet<u64>,
}

#[derive(Default)]
pub(crate) struct Attachments {
    jobs: RefCell<HashMap<String, download::Download>>,
    urls: RefCell<Vec<URLWaiter>>,
    downloads: RefCell<scheduler::Queue>,
    uploads: RefCell<scheduler::Queue>,
    retained: RefCell<HashMap<String, Holds>>,
    budget: Cell<i64>,
    trimming: Cell<bool>,
    last_touch: RefCell<HashMap<String, i64>>,
    pub statuses: RefCell<HashMap<String, Value>>,
    // 仅串行化索引检查与最终发布，不在此锁内下载。
    pub index: Mutex<()>,
}

fn missing(fid: &str) -> Value {
    json!({"fileId":fid,"status":"not_downloaded","downloadedBytes":0})
}
fn ready(fid: &str, size: i64) -> Value {
    json!({"fileId":fid,"status":"downloaded","sizeBytes":size,"downloadedBytes":size})
}

impl Client {
    pub(crate) fn configure_files(&self, config: &Value) {
        self.files
            .downloads
            .borrow_mut()
            .limit(config["maxConcurrentDownloads"].as_u64().unwrap_or(3));
        self.files
            .uploads
            .borrow_mut()
            .limit(config["maxConcurrentUploads"].as_u64().unwrap_or(2));
        self.files.budget.set(
            config["maxCacheBytes"]
                .as_i64()
                .unwrap_or(2_147_483_648)
                .max(0),
        );
    }
    fn publish_file(&self, state: Value) {
        let key = state["fileId"].as_str().unwrap().to_owned();
        let mut values = self.files.statuses.borrow_mut();
        match state["status"].as_str() {
            Some("downloaded" | "not_downloaded") => {
                values.remove(&key);
            }
            _ => {
                if values.len() >= 4096 {
                    values.retain(|_, v| {
                        matches!(v["status"].as_str(), Some("queued" | "downloading"))
                    })
                }
                values.insert(key, state.clone());
            }
        }
        self.emit("attachment.changed", state);
    }
    pub(crate) async fn attachments(&self, op: &str, a: &Value) -> Result {
        match op {
            "attachments.upload" => self.upload(a).await,
            "attachments.playbackUrl" => {
                let address = self.resolve_url(&id(a, "fileId")?).await?;
                Ok(json!(text(&address, "url")?))
            }
            "attachments.get" => {
                let key = id(a, "fileId")?;
                let value = self.get_file(key.clone()).await?;
                if a["retain"] == true {
                    let mut retained = self.files.retained.borrow_mut();
                    let holds = retained.entry(key).or_default();
                    if let Some(lease) = a["lease"].as_u64() {
                        holds.leases.insert(lease);
                    } else {
                        holds.legacy += 1;
                    }
                }
                Ok(value)
            }
            "attachments.cancel" => self.cancel_file(&id(a, "fileId")?).await,
            "attachments.release" => {
                let key = id(a, "fileId")?;
                if let Some(holds) = self.files.retained.borrow_mut().get_mut(&key) {
                    if let Some(lease) = a["lease"].as_u64() {
                        holds.leases.remove(&lease);
                    } else {
                        holds.legacy = holds.legacy.saturating_sub(1);
                    }
                    if holds.legacy > 0 || !holds.leases.is_empty() {
                        return Ok(Value::Null);
                    }
                } else if a["lease"].is_number() {
                    return Ok(Value::Null);
                }
                self.files.retained.borrow_mut().remove(&key);
                self.io("files", json!({"action":"release","fileId":key}))
                    .await?;
                Ok(Value::Null)
            }
            "attachments.states" => {
                let input = array(&a["ids"])?;
                if input.len() > 5000 {
                    return Err("invalid_batch".into());
                }
                let ids = input
                    .iter()
                    .map(|v| uuid(v.as_str().unwrap_or("")))
                    .collect::<Result<Vec<_>>>()?;
                let mut states = HashMap::new();
                for chunk in ids.chunks(400) {
                    states.extend(self.local_files(chunk, false).await?);
                }
                Ok(Value::Array(
                    ids.iter().map(|key| states[key].clone()).collect(),
                ))
            }
            "attachments.usage" => {
                self.reconcile_cache().await?;
                let rows=self.rows("SELECT count(*) AS count, coalesce(sum(size_bytes),0) AS sizeBytes FROM attachments",json!([])).await?;
                Ok(rows[0].clone())
            }
            "attachments.remove" => {
                let fid = id(a, "fileId")?;
                let _guard = self.files.index.lock().await;
                let removed = self.evict(&[fid]).await?;
                Ok(json!(removed > 0))
            }
            "attachments.clear" => {
                let _guard = self.files.index.lock().await;
                let rows = self
                    .rows(
                        "SELECT file_id FROM attachments ORDER BY last_accessed_at",
                        json!([]),
                    )
                    .await?;
                let mut count = 0;
                for chunk in rows.chunks(200) {
                    let ids = chunk
                        .iter()
                        .map(|row| id(row, "file_id"))
                        .collect::<Result<Vec<_>>>()?;
                    count += self.evict(&ids).await?;
                }
                Ok(json!({"removed":count}))
            }
            _ => Err("unknown_method".into()),
        }
    }
    async fn evict(&self, ids: &[String]) -> Result<usize> {
        let rows = self
            .rows(
                "SELECT file_id FROM attachments
             WHERE file_id IN (SELECT value FROM json_each(?))
               AND NOT EXISTS (SELECT 1 FROM drafts WHERE instr(lower(data),attachments.file_id)>0)
               AND NOT EXISTS (SELECT 1 FROM messages WHERE status IN (1,2,3)
                               AND instr(lower(data),attachments.file_id)>0)",
                json!([json!(ids).to_string()]),
            )
            .await?;
        let mut evicted = rows
            .iter()
            .map(|r| id(r, "file_id"))
            .collect::<Result<Vec<_>>>()?;
        evicted.retain(|key| {
            !self.files.jobs.borrow().contains_key(key)
                && !self.files.retained.borrow().contains_key(key)
        });
        self.remove_files(&evicted).await?;
        Ok(evicted.len())
    }
    async fn remove_files(&self, ids: &[String]) -> Result<()> {
        if ids.is_empty() {
            return Ok(());
        }
        self.io("files", json!({"action":"remove","ids":ids}))
            .await?;
        self.db(
            vec![sql(
                "DELETE FROM attachments WHERE file_id IN (SELECT value FROM json_each(?))",
                json!([json!(ids).to_string()]),
            )],
            true,
        )
        .await?;
        for fid in ids {
            self.publish_file(missing(fid));
        }
        Ok(())
    }
    // 仅检查索引和文件系统。不能因为列表查询而申请下载地址或打开整个文件。
    async fn local_files(&self, ids: &[String], open: bool) -> Result<HashMap<String, Value>> {
        let _guard = self.files.index.lock().await;
        let mut result = HashMap::new();
        let mut checks = vec![];
        let rows = self.rows(
            "SELECT DISTINCT j.value AS file_id, a.size_bytes,
                    coalesce((SELECT max(live) FROM attachment_refs WHERE file_id=j.value),1) AS allowed
             FROM json_each(?) j LEFT JOIN attachments a ON a.file_id=j.value",
            json!([json!(ids).to_string()]),
        ).await?;
        let mut invalid = vec![];
        for row in rows {
            let fid = id(&row, "file_id")?;
            let mut state = self
                .files
                .statuses
                .borrow()
                .get(&fid)
                .cloned()
                .unwrap_or_else(|| missing(&fid));
            // 新的有效引用可以恢复已撤回消息曾经引用的同一个文件。
            if state["error"] == "attachment_unavailable" && row["allowed"] != 0 {
                self.files.statuses.borrow_mut().remove(&fid);
                state = missing(&fid);
            }
            if row["allowed"] == 0 {
                if !row["size_bytes"].is_null() {
                    invalid.push(fid.clone());
                }
                state = json!({"fileId":fid,"downloadedBytes":0,"status":"expired","error":"attachment_unavailable"});
            } else if let Some(size) = row["size_bytes"].as_i64() {
                checks.push(ready(&fid, size));
            }
            result.insert(fid, state);
        }
        if !checks.is_empty() {
            let entries = self
                .io("files", json!({"action":"stat","items":checks,"open":open}))
                .await?;
            let entries = array(&entries)?;
            if entries.len() != checks.len() {
                return Err("bad_file_stat".into());
            }
            for (mut state, info) in checks.into_iter().zip(entries) {
                let fid = id(&state, "fileId")?;
                if info["sizeBytes"] != state["sizeBytes"] {
                    invalid.push(fid);
                    continue;
                }
                if open {
                    state["localUri"] = json!(text(info, "localUri")?);
                }
                result.insert(fid, state);
            }
        }
        self.remove_files(&invalid).await?;
        Ok(result)
    }
}
