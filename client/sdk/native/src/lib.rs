//! 移动宿主：在平台专用后台队列中解释执行与桌面和浏览器相同的 WASM。
const CORE: &[u8] = include_bytes!("../../dist/core.wasm");
mod ffi;
mod files;
use rusqlite::{params_from_iter, types::Value as Column, Connection};
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    time::{SystemTime, UNIX_EPOCH},
};
use wasmi::{Engine, Linker, Memory, Module, Store, TypedFunc};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
struct Machine {
    store: Store<()>,
    memory: Memory,
    reserve: TypedFunc<i32, i32>,
    dispatch: TypedFunc<(), i32>,
    length: TypedFunc<(), i32>,
    db: Connection,
    files: Option<std::path::PathBuf>,
}

impl Machine {
    fn open(path: &str) -> Result<Self> {
        let engine = Engine::default();
        let module = Module::new(&engine, CORE)?;
        let mut store = Store::new(&engine, ());
        let instance = Linker::new(&engine)
            .instantiate(&mut store, &module)?
            .start(&mut store)?;
        let db = Connection::open(path)?;
        db.execute_batch(
            "PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;",
        )?;
        Ok(Self {
            memory: instance.get_memory(&store, "memory").ok_or("memory")?,
            reserve: instance.get_typed_func(&store, "reserve_input")?,
            dispatch: instance.get_typed_func(&store, "dispatch")?,
            length: instance.get_typed_func(&store, "output_len")?,
            store,
            db,
            files: std::path::Path::new(path)
                .parent()
                .filter(|s| s.is_absolute())
                .map(|s| s.join("attachments")),
        })
    }
    fn step(&mut self, mut packet: Value) -> Result<Vec<Value>> {
        if !packet.is_object() {
            return Err("invalid_frame".into());
        }
        packet["now"] = json!(SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as u64);
        let raw = serde_json::to_vec(&packet)?;
        let base = self.reserve.call(&mut self.store, raw.len().try_into()?)?;
        self.memory.write(&mut self.store, base as usize, &raw)?;
        let offset = self.dispatch.call(&mut self.store, ())? as usize;
        let length = self.length.call(&mut self.store, ())? as usize;
        Ok(serde_json::from_slice(
            self.memory
                .data(&self.store)
                .get(offset..offset.checked_add(length).ok_or("size")?)
                .ok_or("bounds")?,
        )?)
    }
    // 按账号串行执行，移动网络和时钟异步返回；SQLite 不经过 UI 线程。
    fn pump(&mut self, frame: Value) -> Result<Vec<Value>> {
        let mut inputs = VecDeque::from([frame]);
        let mut out = Vec::new();
        while let Some(input) = inputs.pop_front() {
            for packet in self.step(input)? {
                let local_file = packet["op"] == "files"
                    && !matches!(
                        packet["args"]["action"].as_str(),
                        Some("download" | "avatar" | "stage" | "cancel")
                    );
                if packet["t"] != "io"
                    || (!local_file && !matches!(packet["op"].as_str(), Some("init" | "db")))
                {
                    out.push(packet);
                    continue;
                }
                // 动图不交给平台单帧解码器。只有静态图才由现有后台文件队列尝试压缩。
                if local_file && packet["args"]["action"] == "avatarThumbnail" {
                    if self
                        .files
                        .as_deref()
                        .is_some_and(|dir| files::static_avatar(dir, &packet["args"]))
                    {
                        out.push(packet);
                    } else {
                        inputs.push_back(json!({"t":"done","id":packet["id"],"value":null}));
                    }
                    continue;
                }
                let result = if local_file {
                    files::execute(self.files.as_deref().ok_or("folder")?, &packet["args"])
                } else {
                    self.execute(&packet)
                };
                inputs.push_back(match result {
                    Ok(v) => json!({"t":"done","id":packet["id"],"value":v}),
                    Err(_) => json!({"t":"done","id":packet["id"],"error":"storage"}),
                })
            }
        }
        Ok(out)
    }
    fn execute(&mut self, packet: &Value) -> Result<Value> {
        let args = &packet["args"];
        if packet["op"] == "init" {
            let version: i64 = self
                .db
                .query_row("PRAGMA user_version", [], |row| row.get(0))?;
            if (0..9).contains(&version) && args["version"] == 9 {
                let tx = self.db.transaction()?;
                if version == 0 {
                    tx.execute_batch(args["schema"].as_str().ok_or("schema")?)?;
                }
                if version < 2 {
                    tx.execute_batch(args["attachments"].as_str().ok_or("attachments")?)?;
                }
                if version < 3 {
                    tx.execute_batch(args["contacts"].as_str().ok_or("contacts")?)?;
                }
                if version < 4 {
                    tx.execute_batch(args["p0"].as_str().ok_or("p0")?)?;
                }
                if version < 5 {
                    tx.execute_batch(args["avatars"].as_str().ok_or("avatars")?)?;
                }
                if version < 6 {
                    tx.execute_batch(args["stickers"].as_str().ok_or("stickers")?)?;
                }
                if version < 7 {
                    tx.execute_batch(args["stickerVariants"].as_str().ok_or("stickerVariants")?)?;
                }
                if version < 8 {
                    tx.execute_batch(args["uiSearch"].as_str().ok_or("uiSearch")?)?;
                }
                tx.execute_batch(args["uiResources"].as_str().ok_or("uiResources")?)?;
                tx.commit()?;
            } else if args["version"] != version {
                return Err("schema_version".into());
            }
            // 校准实例不运行 sweep，首次恢复附件也必须有独立的落盘目录。
            if let Some(folder) = &self.files {
                std::fs::create_dir_all(folder)?;
            }
            return Ok(json!({"files":self.files.is_some(),"device":std::env::consts::OS}));
        }
        let transaction = if args["write"] == true {
            self.db
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?
        } else {
            self.db.transaction()?
        };
        let mut result = Vec::new();
        for statement in args["statements"].as_array().ok_or("statements")? {
            let sql = statement[0].as_str().ok_or("sql")?;
            let mut stmt = transaction.prepare_cached(sql)?;
            let params = statement[1]
                .as_array()
                .ok_or("args")?
                .iter()
                .map(bind)
                .collect::<Result<Vec<_>>>()?;
            let cols: Vec<String> = stmt.column_names().into_iter().map(str::to_owned).collect();
            let mut values = Vec::new();
            let mut rows = stmt.query(params_from_iter(params))?;
            while let Some(row) = rows.next()? {
                let mut obj = json!({});
                for (i, name) in cols.iter().enumerate() {
                    obj[name] = match row.get::<_, Column>(i)? {
                        Column::Null => Value::Null,
                        Column::Integer(v) => json!(v),
                        Column::Real(v) => json!(v),
                        Column::Text(v) => Value::String(v),
                        Column::Blob(v) if v.len() == 16 => {
                            let hex =
                                format!("{:032x}", u128::from_be_bytes(v.try_into().unwrap()));
                            json!(format!(
                                "{}-{}-{}-{}-{}",
                                &hex[..8],
                                &hex[8..12],
                                &hex[12..16],
                                &hex[16..20],
                                &hex[20..]
                            ))
                        }
                        _ => return Err("blob".into()),
                    };
                }
                values.push(obj);
            }
            result.push(Value::Array(values));
        }
        transaction.commit()?;
        Ok(Value::Array(result))
    }
}
fn bind(v: &Value) -> Result<Column> {
    Ok(match v {
        Value::Null => Column::Null,
        Value::String(s) => Column::Text(s.clone()),
        Value::Number(n) => Column::Integer(n.as_i64().ok_or("integer")?),
        Value::Object(map) => {
            let raw = map
                .get("uuid")
                .and_then(Value::as_str)
                .ok_or("uuid")?
                .replace('-', "");
            if raw.len() != 32 {
                return Err("uuid".into());
            }
            Column::Blob(u128::from_str_radix(&raw, 16)?.to_be_bytes().to_vec())
        }
        _ => return Err("binding".into()),
    })
}

#[cfg(test)]
mod migration_tests;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mobile_v7_forward_ui_search_backfill() -> Result<()> {
        let mut core = Machine::open(":memory:")?;
        for script in [
            include_str!("../../core/src/store/migrations/001_base.sql"),
            include_str!("../../core/src/store/migrations/002_attachments.sql"),
            include_str!("../../core/src/store/migrations/003_contacts.sql"),
            include_str!("../../core/src/store/migrations/004_read_and_search.sql"),
            include_str!("../../core/src/store/migrations/005_avatars.sql"),
            include_str!("../../core/src/store/migrations/006_stickers.sql"),
            include_str!("../../core/src/store/migrations/007_sticker_variants.sql"),
        ] {
            core.db.execute_batch(script)?;
        }
        let cid = "a0000000-0000-4000-8000-000000000001";
        let mid = "a0000000-0000-4000-8000-000000000002";
        core.db.execute(
            "INSERT INTO conversations(id,data) VALUES(x'a0000000000040008000000000000001',?)",
            [json!({"id":cid,"type":"group","last_message_seq":1,"last_event_seq":0,"history_visible_from_seq":1}).to_string()],
        )?;
        core.db.execute(
            "INSERT INTO messages(id,conversation_id,seq,sender_type,data,created) VALUES(x'a0000000000040008000000000000002',x'a0000000000040008000000000000001',1,'user',?,0)",
            [json!({"id":mid,"conversation_id":cid,"seq":1,"body":{"type":"forward_bundle","item_count":1,"items":[{"body":{"type":"ui","version":1,"blocks":[{"type":"text","text":"forwardneedle"}]}}]},"created_at":"2026-12-16T01:00:00Z"}).to_string()],
        )?;
        let before: String = core
            .db
            .query_row("SELECT search_text FROM messages", [], |r| r.get(0))?;
        assert_eq!(before, "");
        core.pump(json!({"t":"call","id":1,"op":"start","args":{"userId":cid,"online":false}}))?;
        let version: i64 = core.db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        assert_eq!(version, 9);
        let out = core.pump(
            json!({"t":"call","id":2,"op":"messages.search","args":{"keyword":"forwardneedle"}}),
        )?;
        let page = out
            .iter()
            .find(|v| v["value"]["items"].is_array())
            .ok_or("missing_search_reply")?;
        assert_eq!(page["value"]["items"][0]["id"], mid);
        Ok(())
    }

    #[test]
    fn mobile_v5_ui_search_backfill() -> Result<()> {
        let mut core = Machine::open(":memory:")?;
        for script in [
            include_str!("../../core/src/store/migrations/001_base.sql"),
            include_str!("../../core/src/store/migrations/002_attachments.sql"),
            include_str!("../../core/src/store/migrations/003_contacts.sql"),
            include_str!("../../core/src/store/migrations/004_read_and_search.sql"),
            include_str!("../../core/src/store/migrations/005_avatars.sql"),
        ] {
            core.db.execute_batch(script)?;
        }
        let cid = "a0000000-0000-4000-8000-000000000001";
        let mid = "a0000000-0000-4000-8000-000000000002";
        core.db.execute(
            "INSERT INTO conversations(id,data) VALUES(x'a0000000000040008000000000000001',?)",
            [json!({"id":cid,"type":"group","last_message_seq":1,"last_event_seq":0,"history_visible_from_seq":1}).to_string()],
        )?;
        core.db.execute(
            "INSERT INTO messages(id,conversation_id,seq,sender_type,data,created) VALUES(x'a0000000000040008000000000000002',x'a0000000000040008000000000000001',1,'app',?,0)",
            [json!({"id":mid,"conversation_id":cid,"seq":1,"body":{"type":"ui","version":1,"blocks":[{"type":"text","text":"uniqueneedle"}]},"created_at":"2026-12-16T01:00:00Z"}).to_string()],
        )?;
        let before: String = core
            .db
            .query_row("SELECT search_text FROM messages", [], |r| r.get(0))?;
        assert_eq!(before, "");
        core.pump(json!({"t":"call","id":1,"op":"start","args":{"userId":cid,"online":false}}))?;
        let version: i64 = core.db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        assert_eq!(version, 9);
        let out = core.pump(
            json!({"t":"call","id":2,"op":"messages.search","args":{"keyword":"uniqueneedle"}}),
        )?;
        let page = out
            .iter()
            .find(|v| v["value"]["items"].is_array())
            .ok_or("missing_search_reply")?;
        assert_eq!(page["value"]["items"][0]["id"], mid);
        Ok(())
    }

    #[test]
    fn mobile_wasm_sqlite_restart_and_outbox() -> Result<()> {
        let dir = std::env::temp_dir().join(format!(
            "sdk-native-{}-{}",
            std::process::id(),
            SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos()
        ));
        std::fs::create_dir(&dir)?;
        let db = dir.join("client.db");
        let key = "a0000000-0000-4000-8000-000000000001";
        for round in 0..2 {
            let mut core = Machine::open(db.to_str().unwrap())?;
            let out = core.pump(
                json!({"t":"call","id":1,"op":"start","args":{"userId":key,"online":false}}),
            )?;
            assert!(out.iter().any(|v| v["value"]["userId"] == key));
            let catalog = core.pump(json!({"t":"call","id":6,"op":"stickers.list","args":{}}))?;
            assert_eq!(
                catalog[0]["value"],
                json!({"initialized":false,"builtinItems":[],"items":[]})
            );
            if round == 0 {
                core.pump(json!({"t":"call","id":2,"op":"drafts.save","args":{"conversationId":key,"body":{"content":"草稿"}}}))?;
                let ops=core.pump(json!({"t":"call","id":3,"op":"messages.send","args":{"conversationId":key,"body":{"type":"text","content":"测试"}}}))?;
                let request = ops.iter().find(|v| v["op"] == "uuid").unwrap();
                let sent = core.pump(json!({"t":"done","id":request["id"],"value":key}))?;
                assert!(sent.iter().any(|v| v["value"]["sendStatus"] == "pending"));
            }
            let rows = core.pump(json!({"t":"call","id":4,"op":"messages.pending","args":{}}))?;
            assert_eq!(rows[0]["value"][0]["client_message_id"], key);
            let draft = core
                .pump(json!({"t":"call","id":5,"op":"drafts.get","args":{"conversationId":key}}))?;
            assert_eq!(draft[0]["value"]["content"], "草稿");
        }
        std::fs::remove_file(db)?;
        std::fs::remove_dir(dir.join("attachments"))?;
        std::fs::remove_dir(dir)?;
        Ok(())
    }
}
