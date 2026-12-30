use super::*;

const COLLECTION: &str = "/me/stickers";

fn sticker(value: &Value, expected: Option<&str>) -> Result {
    let id = sticker_id(&value["id"]).map_err(|_| "bad_response")?;
    let name = value["name"].as_str().ok_or("bad_response")?;
    let url = value["url"].as_str().ok_or("bad_response")?;
    if expected.is_some_and(|s| s != id)
        || name.trim().is_empty()
        || name.chars().count() > 32
        || name.chars().any(char::is_control)
        || url.is_empty()
        || url.len() > 4096
        || url.chars().any(char::is_control)
    {
        return Err("bad_response".into());
    }
    let mut item = json!({"id":id,"name":name,"url":url});
    if !value["thumbnail_url"].is_null() {
        let thumbnail = text(value, "thumbnail_url").map_err(|_| "bad_response")?;
        if thumbnail.len() > 4096 || thumbnail.chars().any(char::is_control) {
            return Err("bad_response".into());
        }
        item["thumbnailUrl"] = json!(thumbnail);
    }
    Ok(item)
}

fn items(raw: &Value, builtin: bool) -> Result<Vec<Value>> {
    let mut seen = HashSet::new();
    array(raw)?
        .iter()
        .map(|value| {
            let item = sticker(value, None)?;
            let id = text(&item, "id")?;
            if (builtin && !id.starts_with("builtin:")) || !seen.insert(id) {
                return Err("bad_response".into());
            }
            Ok(item)
        })
        .collect()
}

impl Client {
    pub(super) async fn refresh_stickers(&self) -> Result {
        let _edit = self.stickers.edits.lock().await;
        let data = self
            .http("GET", COLLECTION, Value::Null, self.priority)
            .await?;
        let list = json!({"initialized":true,"builtinItems":items(&data["builtin_items"],true)?,"items":items(&data["items"],false)?});
        if self.sticker_list().await? != list {
            self.replace_catalog(&list).await?;
            self.emit("stickers.changed", Value::Null);
        }
        Ok(list)
    }

    pub(super) async fn sticker_detail(&self, key: &str) -> Result {
        self.stickers
            .details
            .run(key, async {
                if let Some(item) = self.known_sticker(key).await? {
                    return Ok(item);
                }
                self.fetch_sticker_detail(key, None).await
            })
            .await
    }

    pub(super) async fn fetch_sticker_detail(&self, key: &str, previous: Option<&Value>) -> Result {
        let data = self
            .http(
                "GET",
                &format!("/stickers/{key}"),
                Value::Null,
                self.priority,
            )
            .await?;
        self.save_detail(sticker(&data, Some(key))?, previous).await
    }

    pub(super) async fn edit_sticker(&self, key: &str, add: bool) -> Result {
        let _edit = self.stickers.edits.lock().await;
        let item = if add {
            let data = self
                .http("POST", COLLECTION, json!({"sticker_id":key}), self.priority)
                .await?;
            Some(sticker(&data, Some(key))?)
        } else {
            self.http(
                "DELETE",
                &format!("{COLLECTION}/{key}"),
                Value::Null,
                self.priority,
            )
            .await?;
            None
        };
        Ok(self.finish_sticker_edit(key, item.as_ref(), None).await)
    }

    // 业务写入已由服务端确认。本地写入失败只能提示重新刷新，不能重放上传。
    async fn finish_sticker_edit(
        &self,
        key: &str,
        item: Option<&Value>,
        upload: Option<(&str, i64)>,
    ) -> Value {
        let pending = match self.save_collection_change(key, item).await {
            Ok(changed) => {
                // 先接管上传副本，再通知订阅者，避免收到事件后立即重复下载。
                if let Some((file, size)) = upload {
                    if let Err(code) = self.keep_sticker_upload(key, file, size).await {
                        self.emit("stickers.error", json!({"id":key,"code":code}));
                    }
                }
                if changed {
                    self.emit("stickers.changed", Value::Null);
                }
                false
            }
            Err(code) => {
                self.emit("stickers.error", json!({"id":key,"code":code}));
                true
            }
        };
        let mut result = json!({"syncPending":pending});
        if let Some(item) = item {
            result["sticker"] = item.clone()
        }
        result
    }

    pub(super) async fn upload_sticker(&self, a: &Value) -> Result {
        if !self.online.get() {
            return Err("offline".into());
        }
        let name = a["stickerName"].as_str().unwrap_or("").trim();
        if name.is_empty() || name.chars().count() > 32 || name.chars().any(char::is_control) {
            return Err("invalid_sticker_name".into());
        }
        let file = self.new_file_key().await?;
        let size = self
            .stage_file(&file, &text(a, "source")?, NO_SIZE_LIMIT)
            .await?;
        let upload = json!({"key":file,"name":"sticker.webp","field":"file","contentType":"image/webp","sizeBytes":size,"fields":{"name":name}});
        let result = async {
            let _edit = self.stickers.edits.lock().await;
            let data = self.post_file(COLLECTION, &upload, None).await?;
            let item = sticker(&data, None)?;
            let key = id(&item, "id").map_err(|_| "bad_response")?;
            Ok(self
                .finish_sticker_edit(&key, Some(&item), Some((&file, size)))
                .await)
        }
        .await;
        if let Err(code) = self.discard(&file, true).await {
            self.emit("stickers.error", json!({"code":code}));
        }
        result
    }
}
