use super::*;

const CACHE_BYTES: i64 = 256 * 1024 * 1024;
const MIME: &str = "image/webp";
const ORIGINAL: &str = "original";
const THUMBNAIL: &str = "thumbnail";

#[derive(Clone, Copy)]
struct Resource<'a> {
    id: &'a str,
    variant: &'static str,
}

impl Resource<'_> {
    fn url(&self, item: &Value) -> Result<String> {
        text(
            item,
            if self.variant == THUMBNAIL {
                "thumbnailUrl"
            } else {
                "url"
            },
        )
    }
    fn flight(&self, generation: u64) -> String {
        format!("{generation}:{}:{}", self.variant, self.id)
    }
}

#[derive(Default)]
pub(super) struct Images {
    downloads: Flights,
    generation: Cell<u64>,
    active: RefCell<HashSet<String>>,
    queue: RefCell<scheduler::Queue>,
    // 只保护文件与索引的交接；不在锁内等待网络或目录更新。
    index: Mutex<()>,
    // 同一表情重下后文件 ID 会变化。旧句柄只能作废自己拿到的副本。
    held: RefCell<HashMap<String, HashMap<i64, Option<String>>>>,
    over_budget: Cell<bool>,
}

fn webp_size(meta: &Value) -> Result<i64> {
    let size = seq(&meta["sizeBytes"])?;
    let header = array(&meta["header"])?;
    let signature = header
        .iter()
        .map(|v| v.as_u64().and_then(|n| u8::try_from(n).ok()))
        .collect::<Option<Vec<_>>>()
        .ok_or("invalid_sticker_image")?;
    if meta["contentType"] != MIME
        || size < 16
        || signature.len() != 16
        || !signature.starts_with(b"RIFF")
        || &signature[8..12] != b"WEBP"
        || !matches!(&signature[12..], b"VP8 " | b"VP8L" | b"VP8X")
        || i64::from(u32::from_le_bytes(signature[4..8].try_into().unwrap())) + 8 != size
    {
        return Err("invalid_sticker_image".into());
    }
    Ok(size)
}

fn local(key: &str, file: &str, size: i64, info: &Value) -> Result {
    if info["sizeBytes"] != size {
        return Err("size_mismatch".into());
    }
    Ok(
        json!({"id":key,"fileId":file,"localUri":text(info,"localUri")?,"sizeBytes":size,"contentType":MIME}),
    )
}

impl Client {
    pub(crate) fn stop_sticker_transfers(&self) {
        let images = &self.stickers.images;
        // 断网后立刻重连也不能复用旧任务或接纳迟到的文件。
        images.generation.set(images.generation.get() + 1);
        for file in images.active.take() {
            let client = self.clone();
            self.spawn(async move {
                let _ = client
                    .io("files", json!({"action":"cancel","fileId":file}))
                    .await;
            });
        }
    }

    fn check_sticker_transfer(&self, generation: u64) -> Result<()> {
        if generation != self.stickers.images.generation.get() {
            return Err("cancelled".into());
        }
        if !self.online.get() {
            return Err("offline".into());
        }
        Ok(())
    }

    pub(super) async fn sticker_image(&self, key: &str, a: &Value) -> Result {
        let images = &self.stickers.images;
        let generation = images.generation.get();
        let variant = match a.get("variant").and_then(Value::as_str) {
            None if a["variant"].is_null() => ORIGINAL,
            Some(ORIGINAL) => ORIGINAL,
            Some(THUMBNAIL) => {
                let item = if a["cacheOnly"] == true {
                    let Some(local) = self.known_sticker(key).await? else {
                        return Ok(Value::Null);
                    };
                    local
                } else {
                    self.sticker_detail(key).await?
                };
                // 旧目录没有缩略图；小静图与原图同址。两者均复用原图索引和在途请求。
                if item["thumbnailUrl"].is_string() && item["thumbnailUrl"] != item["url"] {
                    THUMBNAIL
                } else {
                    ORIGINAL
                }
            }
            _ => return Err("invalid_variant".into()),
        };
        let resource = Resource { id: key, variant };
        let lease = if a["retain"] == true {
            Some(seq(&a["lease"])?)
        } else {
            None
        };
        if let Some(n) = lease {
            images
                .held
                .borrow_mut()
                .entry(key.to_owned())
                .or_default()
                .insert(n, None);
        }
        let mut result = if a["cacheOnly"] == true {
            let _index = images.index.lock().await;
            self.cached_sticker(resource).await
        } else {
            images
                .downloads
                .run(
                    &resource.flight(generation),
                    self.load_sticker(resource, generation),
                )
                .await
        };
        // 缩略图未缓存且离线或资源不可达时，只借用已有原图。仍走同一套文件租约，
        // 不为降级下载原图，也不把原图记作第二份缩略图。
        if variant == THUMBNAIL
            && self.ready.get()
            && generation == images.generation.get()
            && matches!(&result, Err(code) if matches!(code.as_str(), "offline" | "network" | "url_expired" | "invalid_sticker_image"))
        {
            let _index = images.index.lock().await;
            if let Ok(mut original) = self
                .cached_sticker(Resource {
                    id: key,
                    variant: ORIGINAL,
                })
                .await
            {
                if original.is_object() {
                    original["originalFallback"] = json!(true);
                    result = Ok(original);
                }
            }
        }
        let file = result
            .as_mut()
            .ok()
            .and_then(Value::as_object_mut)
            .and_then(|v| v.remove("fileId"));
        if let Some(n) = lease {
            if let Some(Value::String(file)) = file {
                if let Some(leases) = images.held.borrow_mut().get_mut(key) {
                    leases.insert(n, Some(file));
                }
            } else {
                let _ = self.release_sticker(key, n, false).await;
            }
        }
        result
    }

    pub(super) async fn release_sticker(&self, key: &str, lease: i64, invalid: bool) -> Result {
        let images = &self.stickers.images;
        let _index = images.index.lock().await;
        let (file, shared) = {
            let mut held = images.held.borrow_mut();
            let Some(leases) = held.get_mut(key) else {
                return Ok(Value::Null);
            };
            let Some(file) = leases.remove(&lease) else {
                return Ok(Value::Null);
            };
            let shared = leases.values().any(|other| other == &file);
            if leases.is_empty() {
                held.remove(key);
            }
            (file, shared)
        };
        if let Some(file) = file {
            if shared && invalid {
                // 先解除坏副本的索引，最后一个持有者归还时再删除原文件。
                self.unlink_sticker_files(&[file]).await?;
            } else if !shared {
                let indexed = !self
                    .rows("SELECT 1 FROM sticker_cache WHERE file_id=?", json!([file]))
                    .await?
                    .is_empty();
                if invalid || !indexed {
                    self.forget_sticker_files(&[file]).await?;
                } else {
                    self.io("files", json!({"action":"release","fileId":file}))
                        .await?;
                }
            }
        }
        if images.over_budget.get() {
            self.trim_stickers(None).await?;
        }
        Ok(Value::Null)
    }

    async fn cached_index(&self, resource: Resource<'_>) -> Result<Option<Value>> {
        Ok(self
            .rows(
                "SELECT file_id,size_bytes FROM sticker_cache WHERE sticker_id=? AND variant=?",
                json!([resource.id, resource.variant]),
            )
            .await?
            .pop())
    }

    // 调用方持有 index。命中只读，磁盘被系统回收时才移除失效索引。
    async fn cached_sticker(&self, resource: Resource<'_>) -> Result {
        let Some(row) = self.cached_index(resource).await? else {
            return Ok(Value::Null);
        };
        let file = id(&row, "file_id")?;
        let size = seq(&row["size_bytes"])?;
        let stat=self.io("files",json!({"action":"stat","open":true,"items":[{"fileId":file,"sizeBytes":size,"contentType":MIME}]})).await?;
        if stat[0]["sizeBytes"] != size {
            self.forget_sticker_files(&[file]).await?;
            return Ok(Value::Null);
        }
        local(resource.id, &file, size, &stat[0])
    }

    async fn load_sticker(&self, resource: Resource<'_>, generation: u64) -> Result {
        let images = &self.stickers.images;
        {
            let _index = images.index.lock().await;
            let image = self.cached_sticker(resource).await?;
            if !image.is_null() {
                return Ok(image);
            }
        }
        self.check_sticker_transfer(generation)?;
        let item = self.sticker_detail(resource.id).await?;
        let url = resource.url(&item)?;
        let result = self.download_sticker(resource, &url, generation).await;
        if !matches!(&result, Err(code) if code == "url_expired") {
            return result;
        }
        // 地址迁移只校准当前表情。单个下载任务内最多换址一次，绝不触发目录刷新。
        self.check_sticker_transfer(generation)?;
        let fresh = self.fetch_sticker_detail(resource.id, Some(&item)).await?;
        let next = resource.url(&fresh)?;
        if next == url {
            return result;
        }
        self.download_sticker(resource, &next, generation).await
    }

    async fn download_sticker(&self, resource: Resource<'_>, url: &str, generation: u64) -> Result {
        let images = &self.stickers.images;
        self.check_sticker_transfer(generation)?;
        let file = self.new_file_key().await?;
        let ticket = images.queue.borrow_mut().enter(self.priority)?;
        ticket.await.map_err(|_| "closed")?;
        let downloaded = async {
            self.check_sticker_transfer(generation)?;
            images.active.borrow_mut().insert(file.clone());
            let response = self.download_public_image(&file, url, NO_SIZE_LIMIT).await;
            images.active.borrow_mut().remove(&file);
            self.check_sticker_transfer(generation)?;
            response
        }
        .await;
        images.queue.borrow_mut().leave(self.priority);
        let result = async {
            let meta = downloaded.map_err(|code| match code.as_str() {
                "invalid_avatar" => "invalid_sticker_image".to_owned(),
                "avatar_download" => "network".to_owned(),
                _ => code,
            })?;
            let size = webp_size(&meta)?;
            self.install_sticker(resource, &file, size, Some(generation))
                .await
        }
        .await;
        if result.is_err() {
            let _ = self.discard(&file, false).await;
        }
        result
    }

    pub(super) async fn keep_sticker_upload(&self, key: &str, file: &str, size: i64) -> Result {
        self.install_sticker(
            Resource {
                id: key,
                variant: ORIGINAL,
            },
            file,
            size,
            None,
        )
        .await
    }

    async fn install_sticker(
        &self,
        resource: Resource<'_>,
        file: &str,
        size: i64,
        generation: Option<u64>,
    ) -> Result {
        let images = &self.stickers.images;
        let _index = images.index.lock().await;
        // 已确认的上传可以离线接管暂存副本，下载则必须属于当前联网周期。
        let staged = generation.is_none();
        let validate = || generation.map_or(Ok(()), |g| self.check_sticker_transfer(g));
        if !self.ready.get() {
            return Err("closed".into());
        }
        // 新上传的表情也可能刚好通过一条聊天消息被下载，不替换已发布的句柄。
        let key = resource.id;
        let existing = self.cached_sticker(resource).await?;
        validate()?;
        if !existing.is_null() {
            self.discard(file, staged).await?;
            return Ok(existing);
        }
        let info=self.io("files",json!({"action":"commit","fileId":file,"source":file,"staged":staged,"sizeBytes":size,"contentType":MIME})).await?;
        let result = async {
            let value = local(key, file, size, &info)?;
            let _writer = self.writer().await;
            if !self.ready.get() {
                return Err("closed".into());
            }
            validate()?;
            let write = sql(
                "INSERT INTO sticker_cache(sticker_id,variant,file_id,size_bytes,cached_at) VALUES(?,?,?,?,?) RETURNING sticker_id AS id",
                json!([key,resource.variant,file,size,self.now.get()]),
            );
            let written = self.db(vec![write], true).await?;
            if written[0][0]["id"] != key {
                return Err("storage".into());
            }
            validate()?;
            Ok(value)
        }
        .await;
        if result.is_err() {
            if let Err(code) = self.forget_sticker_files(&[file.to_owned()]).await {
                self.emit("stickers.error", json!({"id":key,"code":code}));
            }
        } else {
            if staged && !images.held.borrow().contains_key(key) {
                let _ = self
                    .io("files", json!({"action":"release","fileId":file}))
                    .await;
            }
            if let Err(code) = self.trim_stickers(Some(file)).await {
                self.emit("stickers.error", json!({"code":code}));
            }
        }
        result
    }

    pub(crate) async fn sticker_usage(&self) -> Result {
        let rows=self.rows("SELECT count(*) AS count,coalesce(sum(size_bytes),0) AS sizeBytes FROM sticker_cache",json!([])).await?;
        Ok(rows[0].clone())
    }

    async fn forget_sticker_files(&self, ids: &[String]) -> Result<()> {
        for chunk in ids.chunks(200) {
            // 各宿主删除不存在的文件都是幂等的。部分失败保留索引，下一次可直接重试。
            self.io("files", json!({"action":"remove","ids":chunk}))
                .await?;
            self.unlink_sticker_files(chunk).await?;
        }
        Ok(())
    }

    async fn unlink_sticker_files(&self, files: &[String]) -> Result<()> {
        let _writer = self.writer().await;
        let clear = sql(
            "DELETE FROM sticker_cache WHERE file_id IN (SELECT value FROM json_each(?))",
            json!([json!(files).to_string()]),
        );
        self.db(vec![clear], true).await?;
        Ok(())
    }

    // 只按写入时间淘汰，不为每次展示写入访问时间。
    async fn trim_stickers(&self, keep: Option<&str>) -> Result<()> {
        let size = seq(&self.sticker_usage().await?["sizeBytes"])?;
        self.stickers.images.over_budget.set(size > CACHE_BYTES);
        if size > CACHE_BYTES {
            self.evict_stickers(keep, Some(size - CACHE_BYTES)).await?;
        }
        Ok(())
    }

    pub(crate) async fn clear_stickers(&self) -> Result {
        let _index = self.stickers.images.index.lock().await;
        self.evict_stickers(None, None).await
    }

    async fn evict_stickers(&self, keep: Option<&str>, mut excess: Option<i64>) -> Result {
        let rows=self.rows("SELECT sticker_id,variant,file_id,size_bytes FROM sticker_cache ORDER BY cached_at,file_id",json!([])).await?;
        let images = &self.stickers.images;
        let mut victims = Vec::new();
        for row in &rows {
            if excess.is_some_and(|n| n <= 0) {
                break;
            }
            let key = text(row, "sticker_id")?;
            let file = id(row, "file_id")?;
            let variant = text(row, "variant")?;
            if keep == Some(file.as_str())
                || images.held.borrow().get(&key).is_some_and(|leases| {
                    leases
                        .values()
                        .any(|f| f.as_ref().is_none_or(|v| *v == file))
                })
                || images
                    .downloads
                    .0
                    .borrow()
                    .contains_key(&format!("{}:{variant}:{key}", images.generation.get()))
            {
                continue;
            }
            victims.push(file);
            if let Some(n) = &mut excess {
                *n -= seq(&row["size_bytes"])?;
            }
        }
        self.forget_sticker_files(&victims).await?;
        images.over_budget.set(excess.is_some_and(|n| n > 0));
        Ok(json!({"removed":victims.len(),"skipped":rows.len()-victims.len()}))
    }
}
