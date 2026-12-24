use super::*;

#[derive(Default)]
pub(super) struct Download {
    priority: usize,
    cancelled: bool,
    waiters: Vec<oneshot::Sender<Result>>,
}
impl Client {
    pub(crate) fn file_progress(&self, v: &Value) {
        let Ok(key) = id(v, "transferId") else { return };
        if v["direction"] == "download" {
            if !self.downloading(&key) {
                return;
            }
            self.publish_file(json!({"fileId":key,"status":"downloading","sizeBytes":v["totalBytes"],"downloadedBytes":v["bytes"]}));
        }
        self.emit("attachment.progress", v.clone());
    }
    fn downloading(&self, key: &str) -> bool {
        self.ready.get()
            && self.online.get()
            && self
                .files
                .jobs
                .borrow()
                .get(key)
                .is_some_and(|j| !j.cancelled)
    }
    pub(super) async fn cancel_file(&self, key: &str) -> Result {
        if let Some(job) = self.files.jobs.borrow_mut().get_mut(key) {
            job.cancelled = true;
        } else {
            return Ok(json!(false));
        }
        self.io("files", json!({"action":"cancel","fileId":key}))
            .await?;
        Ok(json!(true))
    }
    pub(super) async fn get_file(&self, key: String) -> Result {
        let (tx, rx) = oneshot::channel();
        let start = {
            let mut jobs = self.files.jobs.borrow_mut();
            if let Some(existing) = jobs.get_mut(&key) {
                existing.priority = existing.priority.min(self.priority);
                existing.waiters.push(tx);
                false
            } else {
                if jobs.len() >= 2048 {
                    return Err("busy".into());
                }
                jobs.insert(
                    key.clone(),
                    Download {
                        priority: self.priority,
                        waiters: vec![tx],
                        cancelled: false,
                    },
                );
                true
            }
        };
        if start {
            let c = self.clone();
            self.spawn(async move {
                let result = match c.fetch_file(&key).await {
                    Ok(value) => c.check_file_access(&key).await.map(|()| value),
                    Err(e) => Err(e),
                };
                let job = c.files.jobs.borrow_mut().remove(&key).unwrap();
                if let Err(code) = &result {
                    let status = match code.as_str() {
                        "not_found" | "attachment_unavailable" => "expired",
                        "cancelled" | "offline" => "not_downloaded",
                        _ => "failed",
                    };
                    c.publish_file(
                        json!({"fileId":key,"status":status,"error":code,"downloadedBytes":0}),
                    );
                }
                for waiter in job.waiters {
                    let _ = waiter.send(result.clone());
                }
            });
        }
        rx.await.map_err(|_| "closed".to_owned())?
    }
    async fn fetch_file(&self, key: &str) -> Result {
        let mut states = self.local_files(&[key.to_owned()], true).await?;
        let state = states.remove(key).ok_or("bad_file_stat")?;
        if state["status"] == "downloaded" {
            if self
                .files
                .last_touch
                .borrow()
                .get(key)
                .is_none_or(|last| self.now.get() - last >= 60000)
            {
                self.db(
                    vec![sql(
                        "UPDATE attachments SET last_accessed_at=? WHERE file_id=?",
                        json!([self.now.get(), key]),
                    )],
                    true,
                )
                .await?;
                self.remember_touch(key);
            }
            return Ok(state);
        }
        if state["error"] == "attachment_unavailable" {
            return Err("attachment_unavailable".into());
        }
        if !self.online.get() {
            return Err("offline".into());
        }
        if !self.downloading(key) {
            return Err("cancelled".into());
        }
        self.publish_file(json!({"fileId":key,"status":"queued","downloadedBytes":0}));
        let mut address = self.resolve_url(key).await?;
        let p = self.files.jobs.borrow()[key].priority;
        let ticket = self.files.downloads.borrow_mut().enter(p)?;
        ticket.await.map_err(|_| "closed")?;
        let result=async {
            for attempt in 0..2{
                if !self.downloading(key){return Err("cancelled".into())}
                let size=seq(&address["size_bytes"])?;
                if size>500*1024*1024{return Err("request_too_large".into())}
                let url=text(&address,"url")?;
                self.publish_file(json!({"fileId":key,"status":"downloading","downloadedBytes":0,"sizeBytes":size}));
                match self.io("files",json!({"action":"download","fileId":key,"url":url,"sizeBytes":size})).await{
                    Err(code) if attempt==0 && matches!(code.as_str(),"url_expired"|"network")=>{address=self.resolve_url(key).await?;},
                    Err(code)=>return Err(code),
                    Ok(_)=>{
                        let _guard=self.files.index.lock().await;
                        if !self.downloading(key){return Err("cancelled".into())}
                        return self.adopt(key,key,size,false).await
                    }
                }
            }
            Err("network".into())
        }.await;
        self.files.downloads.borrow_mut().leave(p);
        if result.is_err() {
            let _ = self.discard(key, false).await;
        }
        result
    }
    pub(crate) async fn discard(&self, key: &str, staged: bool) -> Result {
        self.io(
            "files",
            json!({"action":"discard","fileId":key,"staged":staged}),
        )
        .await
    }
    async fn check_file_access(&self, fid: &str) -> Result<()> {
        if !self.ready.get() {
            return Err("closed".into());
        }
        let rows = self
            .rows(
                "SELECT coalesce(max(live),1) AS allowed FROM attachment_refs WHERE file_id=?",
                json!([fid]),
            )
            .await?;
        if rows[0]["allowed"] == 0 {
            return Err("attachment_unavailable".into());
        }
        if self
            .files
            .jobs
            .borrow()
            .get(fid)
            .is_some_and(|job| job.cancelled)
        {
            return Err("cancelled".into());
        }
        Ok(())
    }
    pub(super) async fn adopt(&self, fid: &str, source: &str, size: i64, staged: bool) -> Result {
        self.check_file_access(fid).await?;
        let info=self.io("files",json!({"action":"commit","fileId":fid,"source":source,"staged":staged,"sizeBytes":size})).await?;
        if info["sizeBytes"] != size || !info["localUri"].is_string() {
            let _ = self
                .io("files", json!({"action":"remove","ids":[fid]}))
                .await;
            return Err("size_mismatch".into());
        }
        let now = self.now.get();
        let insert = sql(
            "INSERT OR REPLACE INTO attachments(file_id,size_bytes,created_at,last_accessed_at)
             VALUES(?,?,?,?)",
            json!([fid, size, now, now]),
        );
        let saved = self.db(vec![insert], true).await;
        if let Err(code) = saved {
            let _ = self
                .io("files", json!({"action":"remove","ids":[fid]}))
                .await;
            return Err(code);
        }
        if let Err(code) = self.check_file_access(fid).await {
            self.remove_files(&[fid.to_owned()]).await?;
            return Err(code);
        }
        self.remember_touch(fid);
        let mut state = ready(fid, size);
        self.publish_file(state.clone());
        if !self.migration.get() {
            self.schedule_trim(fid);
        }
        state["localUri"] = json!(text(&info, "localUri")?);
        Ok(state)
    }
    // 服务端遇到任何过期 ID 会拒绝整个批次。只对 not_found 二分隔离。
    pub(super) async fn resolve_url(&self, key: &str) -> Result {
        let (tx, rx) = oneshot::channel();
        let flush = {
            let mut q = self.files.urls.borrow_mut();
            q.push((key.to_owned(), tx));
            q.len() == 1
        };
        if flush {
            let c = self.clone();
            self.spawn(async move {
                let _ = c.io("delay", json!(5)).await;
                let mut requests = c.files.urls.take();
                while !requests.is_empty() {
                    let n = requests.len().min(100);
                    let batch = requests.drain(..n).collect::<Vec<_>>();
                    let mut groups = vec![batch];
                    while let Some(mut group) = groups.pop() {
                        let keys = group.iter().map(|(key, _)| key).collect::<Vec<_>>();
                        let result = c
                            .http(
                                "POST",
                                "/temporary-files/read-urls",
                                json!({"file_ids":keys}),
                                c.priority,
                            )
                            .await;
                        if result.as_ref().is_err_and(|e| e == "not_found") && group.len() > 1 {
                            groups.push(group.split_off(group.len() / 2));
                            groups.push(group);
                            continue;
                        }
                        for (key, tx) in group {
                            let info = result.as_ref().map_err(Clone::clone).and_then(|v| {
                                array(&v["urls"])?
                                    .iter()
                                    .find(|entry| entry["file_id"] == key)
                                    .cloned()
                                    .ok_or_else(|| "bad_response".to_owned())
                            });
                            let _ = tx.send(info);
                        }
                    }
                }
            });
        }
        rx.await.map_err(|_| "closed".to_owned())?
    }
}
