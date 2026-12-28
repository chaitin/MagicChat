use super::*;

// 列表和详情刷新只更新元数据，不替换已经提交的本地文件索引。
fn upsert(item: &Value) -> Value {
    sql("INSERT INTO stickers(id,name,url,thumbnail_url) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,url=excluded.url,thumbnail_url=excluded.thumbnail_url",
        json!([item["id"],item["name"],item["url"],item["thumbnailUrl"]]))
}

fn omit_missing_thumbnail(row: &mut Value) {
    if row["thumbnailUrl"].is_null() {
        if let Some(obj) = row.as_object_mut() {
            obj.remove("thumbnailUrl");
        }
    }
}

impl Client {
    pub(super) async fn sticker_list(&self) -> Result {
        let mut data = self.db(vec![
            sql("SELECT initialized FROM sticker_catalog WHERE id=1",json!([])),
            sql("SELECT s.id,s.name,s.url,s.thumbnail_url AS thumbnailUrl FROM sticker_catalog c,json_each(c.builtin_ids) j JOIN stickers s ON s.id=j.value ORDER BY j.key",json!([])),
            sql("SELECT s.id,s.name,s.url,s.thumbnail_url AS thumbnailUrl FROM sticker_catalog c,json_each(c.personal_ids) j JOIN stickers s ON s.id=j.value ORDER BY j.key",json!([])),
        ],false).await?;
        for i in [1, 2] {
            for row in data[i].as_array_mut().ok_or("bad_response")? {
                omit_missing_thumbnail(row);
            }
        }
        Ok(
            json!({"initialized":data[0][0]["initialized"]==1,"builtinItems":data[1],"items":data[2]}),
        )
    }

    pub(super) async fn replace_catalog(&self, list: &Value) -> Result<()> {
        let mut writes = Vec::new();
        let mut orders = vec![];
        for kind in ["builtinItems", "items"] {
            let mut ids = vec![];
            for item in array(&list[kind])? {
                ids.push(&item["id"]);
                writes.push(upsert(item));
            }
            orders.push(json!(ids).to_string());
        }
        writes.push(sql(
            "UPDATE sticker_catalog SET initialized=1,builtin_ids=?,personal_ids=? WHERE id=1",
            json!(orders),
        ));
        let _writer = self.writer().await;
        self.db(writes, true).await?;
        Ok(())
    }

    pub(super) async fn save_collection_change(
        &self,
        key: &str,
        added: Option<&Value>,
    ) -> Result<bool> {
        let _writer = self.writer().await;
        let rows = self
            .rows(
                "SELECT personal_ids AS data FROM sticker_catalog WHERE id=1",
                json!([]),
            )
            .await?;
        let mut keys: Vec<String> =
            serde_json::from_str(&text(&rows[0], "data")?).map_err(|_| "bad_row")?;
        let mut writes = vec![];
        let contains = keys.iter().any(|id| id == key);
        if let Some(item) = added {
            if contains && self.known_sticker(key).await?.as_ref() == Some(item) {
                return Ok(false);
            }
            writes.push(upsert(item));
            if !contains {
                keys.insert(0, key.to_owned());
            }
        } else if contains {
            keys.retain(|id| id != key);
        } else {
            return Ok(false);
        }
        if contains != added.is_some() {
            writes.push(sql(
                "UPDATE sticker_catalog SET personal_ids=? WHERE id=1",
                json!([json!(keys).to_string()]),
            ));
        }
        self.db(writes, true).await?;
        Ok(true)
    }

    pub(super) async fn known_sticker(&self, key: &str) -> Result<Option<Value>> {
        let mut item = self
            .rows(
                "SELECT id,name,url,thumbnail_url AS thumbnailUrl FROM stickers WHERE id=?",
                json!([key]),
            )
            .await?
            .pop();
        if let Some(row) = &mut item {
            omit_missing_thumbnail(row);
        }
        Ok(item)
    }

    pub(super) async fn save_detail(&self, item: Value, previous: Option<&Value>) -> Result {
        let _writer = self.writer().await;
        let key = text(&item, "id")?;
        if let Some(current) = self.known_sticker(&key).await? {
            // 请求期间已由收藏或手动刷新更新过，不能用迟到的详情覆盖。
            if Some(&current) != previous || current == item {
                return Ok(current);
            }
        }
        let mut writes = vec![upsert(&item)];
        if previous.is_some() {
            writes.push(sql(
                "SELECT 1 AS listed FROM sticker_catalog WHERE ? IN (SELECT value FROM json_each(builtin_ids) UNION ALL SELECT value FROM json_each(personal_ids))",
                json!([key]),
            ));
        }
        let rows = self.db(writes, true).await?;
        if rows[1][0]["listed"] == 1 {
            self.emit("stickers.changed", Value::Null);
        }
        Ok(item)
    }
}
