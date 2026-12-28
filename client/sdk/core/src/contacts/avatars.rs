mod download;
mod svg;
use super::*;
use profiles::{kind_of, Key};
use store::sql;

const TTL: i64 = 86400000;
const MAX_BYTES: i64 = 10 * 1024 * 1024;
const CACHE_BYTES: i64 = 64 * 1024 * 1024;
#[derive(Clone)]
struct Entry {
    source: String,
    file: String,
    mime: String,
    size: i64,
    checked: i64,
}
struct Job {
    request: u64,
    source: String,
    waiters: Vec<oneshot::Sender<Result>>,
}
#[derive(Default)]
pub(crate) struct Avatars {
    entries: RefCell<HashMap<Key, Entry>>,
    // 按文件版本而不是实体持有：刷新完成后旧视图仍可读，最后一次归还才回收旧文件。
    leases: RefCell<HashMap<u64, (Key, String)>>,
    jobs: RefCell<HashMap<Key, Job>>,
    queue: RefCell<scheduler::Queue>,
}
fn immutable_avatar(source: &str) -> bool {
    let Some((_, path)) = source.rsplit_once("/avatars/") else {
        return false;
    };
    let Some(path) = path.strip_suffix(".webp") else {
        return false;
    };
    let parts: Vec<_> = path.split('/').collect();
    match parts.as_slice() {
        ["conversations", id, "generated", hash] => {
            Id::parse(id).is_ok() && hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit())
        }
        ["users" | "apps" | "conversations", id, file] => {
            Id::parse(id).is_ok() && Id::parse(file).is_ok()
        }
        _ => false,
    }
}

fn kind(key: Key) -> &'static str {
    key.0.trim_end_matches('s')
}
fn identify(meta: &Value) -> Result<(String, i64)> {
    let size = seq(&meta["sizeBytes"])?;
    if !(1..=MAX_BYTES).contains(&size) {
        return Err("invalid_size".into());
    }
    let raw = array(&meta["header"])?;
    if raw.len() > 16 || raw.len() as i64 > size {
        return Err("invalid_avatar".into());
    }
    let b = raw
        .iter()
        .map(|v| {
            v.as_u64()
                .and_then(|n| u8::try_from(n).ok())
                .ok_or("invalid_avatar")
        })
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let mime = match b.as_slice() {
        [137, 80, 78, 71, 13, 10, 26, 10, ..] => "image/png",
        [255, 216, 255, ..] => "image/jpeg",
        _ if b.starts_with(b"RIFF") && b.get(8..12) == Some(b"WEBP") => "image/webp",
        _ if b.starts_with(b"GIF87a") || b.starts_with(b"GIF89a") => "image/gif",
        _ if b.get(4..12) == Some(b"ftypavif") || b.get(4..12) == Some(b"ftypavis") => "image/avif",
        // 这里只识别候选文件，完整静态 SVG 校验在 commit 前执行。
        _ if size <= svg::MAX_BYTES
            && b.strip_prefix(b"\xef\xbb\xbf")
                .unwrap_or(&b)
                .trim_ascii_start()
                .first()
                .is_none_or(|c| *c == b'<') =>
        {
            "image/svg+xml"
        }
        _ => return Err("invalid_avatar".into()),
    };
    // 旧头像可能在存储时标错图片类型；只在支持的图片类型之间容错，缓存以文件头为准。
    if !matches!(
        meta["contentType"].as_str(),
        Some(
            "image/png"
                | "image/jpeg"
                | "image/webp"
                | "image/gif"
                | "image/avif"
                | "image/svg+xml"
        )
    ) {
        return Err("invalid_avatar".into());
    }
    Ok((mime.to_owned(), size))
}
impl Entry {
    fn result(&self, key: Key, info: &Value) -> Result {
        if info["sizeBytes"] != self.size {
            return Err("size_mismatch".into());
        }
        Ok(
            json!({"kind":kind(key),"id":key.1,"localUri":text(info,"localUri")?,"sizeBytes":self.size,"contentType":self.mime,"versionFile":self.file}),
        )
    }
}
impl Client {
    fn avatar_held(&self, file: &str) -> bool {
        self.avatars
            .leases
            .borrow()
            .values()
            .any(|(_, f)| f == file)
    }
    fn avatar_source(&self, key: Key) -> Option<String> {
        self.profiles
            .borrow()
            .cache
            .get(&key)
            .and_then(|v| v.avatar.as_deref())
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    }
    pub(crate) async fn restore_avatars(&self) -> Result<()> {
        let mut obsolete = vec![];
        let rows = self.rows(
            "SELECT kind,id,source,file_id,content_type,size_bytes,checked_at FROM avatar_cache",
            json!([]),
        ).await?;
        for row in rows {
            let key = (kind_of(&text(&row, "kind")?)?, Id::read(&row["id"])?);
            let entry = Entry {
                file: id(&row, "file_id")?,
                source: text(&row, "source")?,
                mime: text(&row, "content_type")?,
                size: seq(&row["size_bytes"])?,
                checked: seq(&row["checked_at"])?,
            };
            if self.avatar_source(key).is_some() {
                self.avatars.entries.borrow_mut().insert(key, entry);
            } else {
                obsolete.push(entry.file);
            }
        }
        self.erase_avatars(obsolete).await
    }
    async fn erase_avatars(&self, files: Vec<String>) -> Result<()> {
        if files.is_empty() {
            return Ok(());
        }
        // 只按不可复用的文件 ID 清理，不能删掉本实体刚换上的新图。
        let writes = files
            .iter()
            .map(|fid| sql("DELETE FROM avatar_cache WHERE file_id=?", json!([fid])))
            .collect();
        self.db(writes, true).await?;
        self.io("files", json!({"action":"remove","ids":files}))
            .await?;
        Ok(())
    }
    fn notify_avatar(&self, key: Key) {
        self.emit("avatar.changed", json!({"kind":kind(key),"id":key.1}));
    }
    pub(super) fn avatar_source_changed(&self, key: Key, source: Option<&str>) {
        let stale = self
            .avatars
            .jobs
            .borrow()
            .get(&key)
            .is_some_and(|j| Some(j.source.as_str()) != source);
        if stale {
            self.stop_avatar(key)
        }
        let obsolete = self
            .avatars
            .entries
            .borrow()
            .get(&key)
            .is_some_and(|e| Some(e.source.as_str()) != source);
        if source.is_none_or(str::is_empty) {
            // 来源被撤销时，所有历史版本都失效，不能让句柄延长权限。
            let mut files = HashSet::new();
            self.avatars.leases.borrow_mut().retain(|_, (held, file)| {
                if *held != key {
                    return true;
                }
                files.insert(file.clone());
                false
            });
            if let Some(entry) = self.avatars.entries.borrow_mut().remove(&key) {
                files.insert(entry.file);
            }
            if files.is_empty() {
                if stale {
                    self.notify_avatar(key)
                }
                return;
            }
            let c = self.at(LOW);
            self.spawn(async move {
                if let Err(code) = c.erase_avatars(files.into_iter().collect()).await {
                    c.emit("avatar.error", json!({"code":code}))
                }
            });
        }
        if stale || obsolete {
            self.notify_avatar(key)
        }
    }
    fn stop_avatar(&self, key: Key) {
        if let Some(job) = self.avatars.jobs.borrow_mut().remove(&key) {
            for waiter in job.waiters {
                let _ = waiter.send(Err("stale_avatar".into()));
            }
        }
    }
    fn valid_job(&self, key: Key, request: u64) -> bool {
        self.ready.get()
            && self.online.get()
            && self.avatars.jobs.borrow().get(&key).is_some_and(|j| {
                j.request == request && self.avatar_source(key).as_ref() == Some(&j.source)
            })
    }
    async fn read_avatar(&self, key: Key, source: &String, e: &Entry) -> Result<Option<Value>> {
        let info = self
            .io(
                "files",
                json!({"action":"stat","items":[{"fileId":e.file,"sizeBytes":e.size,"contentType":e.mime}],"open":true}),
            )
            .await?;
        if self
            .avatars
            .entries
            .borrow()
            .get(&key)
            .is_none_or(|current| current.file != e.file)
            || self.avatar_source(key).as_ref() != Some(source)
        {
            return Err("stale_avatar".into());
        }
        if info[0]["sizeBytes"] == e.size {
            let mut value = e.result(key, &info[0])?;
            if &e.source != source {
                value["stale"] = json!(true);
            }
            return Ok(Some(value));
        }
        Ok(None)
    }

    // 统一清理只移除空闲缓存，不取消正在换图的请求。
    pub(crate) async fn clear_idle_avatars(&self) -> Result<(usize, usize)> {
        let _guard = self.writer().await;
        let mut files = Vec::new();
        let skipped = {
            let jobs = self.avatars.jobs.borrow();
            let mut entries = self.avatars.entries.borrow_mut();
            entries.retain(|key, entry| {
                if jobs.contains_key(key) || self.avatar_held(&entry.file) {
                    return true;
                }
                files.push(entry.file.clone());
                false
            });
            entries.len()
        };
        let removed = files.len();
        self.erase_avatars(files).await?;
        Ok((removed, skipped))
    }

    pub(crate) async fn avatars(&self, op: &str, a: &Value, request: u64) -> Result {
        if op == "avatars.release" {
            let lease = a["lease"].as_u64().ok_or("invalid_lease")?;
            let _guard = self.writer().await;
            let held = self.avatars.leases.borrow().get(&lease).cloned();
            if let Some((owner, file)) = held {
                let retired = self
                    .avatars
                    .entries
                    .borrow()
                    .get(&owner)
                    .is_none_or(|e| e.file != file);
                let last = !self
                    .avatars
                    .leases
                    .borrow()
                    .iter()
                    .any(|(id, (_, f))| *id != lease && f == &file);
                if retired && last {
                    self.erase_avatars(vec![file]).await?;
                }
                self.avatars.leases.borrow_mut().remove(&lease);
            }
            return Ok(Value::Null);
        }
        if op == "avatars.usage" {
            let map = self.avatars.entries.borrow();
            return Ok(
                json!({"count":map.len(),"sizeBytes":map.values().map(|v|v.size).sum::<i64>()}),
            );
        }
        if op == "avatars.clear" {
            let _guard = self.writer().await;
            let keys = self
                .avatars
                .jobs
                .borrow()
                .keys()
                .copied()
                .collect::<Vec<_>>();
            for key in keys {
                self.stop_avatar(key)
            }
            let mut files = Vec::new();
            self.avatars.entries.borrow_mut().retain(|_, entry| {
                if self.avatar_held(&entry.file) {
                    return true;
                }
                files.push(entry.file.clone());
                false
            });
            let n = files.len();
            self.erase_avatars(files).await?;
            return Ok(json!({"removed":n}));
        }
        let key = (kind_of(&text(a, "kind")?)?, Id::read(&a["id"])?);
        if op == "avatars.remove" {
            let _guard = self.writer().await;
            if self
                .avatars
                .entries
                .borrow()
                .get(&key)
                .is_some_and(|e| self.avatar_held(&e.file))
            {
                return Ok(json!(false));
            }
            self.stop_avatar(key);
            let old = self.avatars.entries.borrow_mut().remove(&key);
            if let Some(entry) = old {
                self.erase_avatars(vec![entry.file]).await?;
                self.notify_avatar(key);
                return Ok(json!(true));
            }
            return Ok(json!(false));
        }
        if !matches!(op, "avatars.get" | "avatars.acquire") {
            return Err("unknown_method".into());
        }
        let mut value = self.get_avatar(key, a, request).await?;
        if let Some(record) = value.as_object_mut() {
            let file = record
                .remove("versionFile")
                .and_then(|id| id.as_str().map(str::to_owned))
                .ok_or("stale_avatar")?;
            if self
                .avatars
                .entries
                .borrow()
                .get(&key)
                .is_none_or(|current| current.file != file)
            {
                return Err("stale_avatar".into());
            }
            if op == "avatars.acquire" {
                let lease = a["lease"].as_u64().ok_or("invalid_lease")?;
                self.avatars.leases.borrow_mut().insert(lease, (key, file));
            }
        }
        Ok(value)
    }
    async fn get_avatar(&self, key: Key, a: &Value, request: u64) -> Result {
        let cache_only = a["cacheOnly"] == true;
        let refresh = a["refresh"] == true;
        if !cache_only
            && self.online.get()
            && (refresh || self.profiles.borrow().needs_profile(&key))
        {
            let loaded = self
                .load_profile(
                    key.0,
                    key.1,
                    self.priority,
                    LoadOptions {
                        refresh,
                        ..LoadOptions::CARD
                    },
                )
                .await;
            if let Err(code) = loaded {
                if refresh || code != "network" || !self.avatars.entries.borrow().contains_key(&key)
                {
                    return Err(code);
                }
            }
        }
        let Some(source) = self.avatar_source(key) else {
            if !cache_only && !self.online.get() && !self.profiles.borrow().cache.contains_key(&key)
            {
                return Err("offline".into());
            }
            return Ok(Value::Null);
        };
        let entry = self.avatars.entries.borrow().get(&key).cloned();
        if let Some(e) = &entry {
            let fresh =
                immutable_avatar(&e.source) || (0..TTL).contains(&(self.now.get() - e.checked));
            let hit = e.source == source && (cache_only || !refresh && fresh);
            if hit || (!cache_only && !self.online.get()) {
                if let Some(value) = self.read_avatar(key, &source, e).await? {
                    return Ok(value);
                }
                self.avatar_source_changed(key, None);
            }
        }
        if cache_only {
            return Ok(Value::Null);
        }
        if !self.online.get() {
            return Err("offline".into());
        }
        let (tx, rx) = oneshot::channel();
        let first = {
            let mut jobs = self.avatars.jobs.borrow_mut();
            let job = jobs.entry(key).or_insert_with(|| Job {
                request,
                source: source.clone(),
                waiters: vec![],
            });
            job.waiters.push(tx);
            job.request == request
        };
        if first {
            let result = self.fetch_avatar(key, &source, request).await;
            let mut jobs = self.avatars.jobs.borrow_mut();
            if jobs.get(&key).is_some_and(|j| j.request == request) {
                for waiter in jobs.remove(&key).unwrap().waiters {
                    let _ = waiter.send(result.clone());
                }
            }
        }
        let result = rx.await.map_err(|_| "closed".to_owned())?;
        // 换图失败只回退到同一实体的有效文件，不把旧图标作新版本。
        if !refresh && result.as_ref().is_err_and(|code| code != "stale_avatar") && self.ready.get()
        {
            if let Some(e) = entry.filter(|e| e.source != source) {
                if let Some(value) = self.read_avatar(key, &source, &e).await? {
                    return Ok(value);
                }
            }
        }
        result
    }
}

#[test]
fn immutable_paths() {
    let id = "00000000-0000-0000-0000-000000000001";
    let prefix = format!("/bucket/avatars/conversations/{id}");
    assert!(immutable_avatar(&format!(
        "{prefix}/generated/{}.webp",
        "a".repeat(64)
    )));
    assert!(immutable_avatar(&format!("{prefix}/{id}.webp")));
    assert!(!immutable_avatar(&format!(
        "{prefix}/generated/latest.webp"
    )));
    assert!(!immutable_avatar("/assets/avatars/builtin/01.webp"));
}

#[test]
fn avatar_requires_image_response_and_known_signature() {
    let mut data =
        json!({"header":[137,80,78,71,13,10,26,10],"sizeBytes":20,"contentType":"image/png"});
    assert!(identify(&data).is_ok());
    data["contentType"] = json!("image/webp");
    assert_eq!(identify(&data).unwrap().0, "image/png");
    data["contentType"] = json!("text/html");
    assert!(identify(&data).is_err());
    data["contentType"] = json!("image/png");
    data["header"] = json!(b"not an image");
    assert!(identify(&data).is_err());
}
