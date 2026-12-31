use super::*;
use std::{env, fs, path::PathBuf, process::Command};

const USER: &str = "00000000-0000-4000-8000-000000000011";
const ROOM: &str = "00000000-0000-4000-8000-000000000012";
const MSG: &str = "00000000-0000-4000-8000-000000000013";

struct Temp(PathBuf);
impl Temp {
    fn new() -> Result<Self> {
        let dir = env::temp_dir().join(format!(
            "sdk-handoff-{}-{}",
            std::process::id(),
            SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos()
        ));
        fs::create_dir(&dir)?;
        Ok(Self(dir))
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

// 使用移动宿主真实的 wasmi、SQLite 和 WAL。只应收到两类校准请求和身份查询。
fn call(machine: &mut Machine, op: &str, args: Value) -> Result<Value> {
    let mut queue = VecDeque::from(machine.pump(json!({"t":"call","op":op,"id":1,"args":args}))?);
    let mut reply = None;
    while let Some(frame) = queue.pop_front() {
        match frame["t"].as_str() {
            Some("reply") => {
                assert!(frame["error"].is_null(), "{:?}", frame["error"]);
                reply = Some(frame["value"].clone())
            }
            Some("io") => {
                assert_eq!(frame["op"], "http");
                let r = &frame["args"];
                let data = match (r["method"].as_str(), r["path"].as_str()) {
                    (Some("GET"), Some("/me")) => json!({"user":{"id":USER}}),
                    (Some("GET"), Some(path)) if path.starts_with("/v2/sync/state?") => {
                        json!({"conversations":[{"id":ROOM,"type":"group","history_visible_from_seq":1,"last_read_seq":0,"last_message_seq":1,"last_event_seq":0}]})
                    }
                    (Some("POST"), Some("/v2/sync/messages")) => {
                        json!({"conversations":[{"id":ROOM,"messages":[{"conversation_id":ROOM,"sender":{"id":USER,"type":"user"},"id":MSG,"seq":1,"body":{"type":"text","content":"x".repeat(65536)}}],"page":{"through_seq":1,"next_seq":1,"has_more_before":false}}]})
                    }
                    _ => panic!("迁移期间出现非校准请求"),
                };
                let raw = json!({"success":true,"data":data}).to_string();
                queue.extend(machine.pump(json!({"t":"done","id":frame["id"],"value":raw}))?);
            }
            Some("event") => {}
            _ => panic!("意外的原生帧"),
        }
    }
    reply.ok_or_else(|| "missing_reply".into())
}

fn open(path: &str, online: bool) -> Result<Machine> {
    let mut m = Machine::open(path)?;
    let start = call(
        &mut m,
        "migration.start",
        json!({"userId":USER,"online":online}),
    )?;
    assert_eq!(start["userId"], USER);
    Ok(m)
}

#[test]
fn ui_icon_references_upgrade_from_v8() -> Result<()> {
    let mut m = Machine::open(":memory:")?;
    for script in [
        include_str!("../../core/src/store/migrations/001_base.sql"),
        include_str!("../../core/src/store/migrations/002_attachments.sql"),
        include_str!("../../core/src/store/migrations/003_contacts.sql"),
        include_str!("../../core/src/store/migrations/004_read_and_search.sql"),
        include_str!("../../core/src/store/migrations/005_avatars.sql"),
        include_str!("../../core/src/store/migrations/006_stickers.sql"),
        include_str!("../../core/src/store/migrations/007_sticker_variants.sql"),
        include_str!("../../core/src/store/migrations/008_ui_search.sql"),
    ] {
        m.db.execute_batch(script)?;
    }
    let icon = "00000000-0000-4000-8000-000000000014";
    m.db.execute(
        "INSERT INTO messages(conversation_id,seq,sender_type,data,created) VALUES(x'00000000000040008000000000000012',1,'app',?,0)",
        [json!({"body":{"type":"forward_bundle","items":[{"body":{"type":"ui","version":1,"blocks":[{"type":"link","title":"入口","url":"https://example.com","icon_file_id":icon}]}}]}}).to_string()],
    )?;
    let before: i64 = m.db.query_row(
        "SELECT count(*) FROM attachment_refs WHERE file_id=?",
        [icon],
        |r| r.get(0),
    )?;
    assert_eq!(before, 0);
    call(
        &mut m,
        "migration.start",
        json!({"userId":USER,"online":false}),
    )?;
    let version: i64 = m.db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    assert_eq!(version, 9);
    let live = |db: &Connection| -> Result<i64> {
        Ok(db.query_row(
            "SELECT live FROM attachment_refs WHERE file_id=?",
            [icon],
            |r| r.get(0),
        )?)
    };
    assert_eq!(live(&m.db)?, 1);
    m.db.execute("UPDATE messages SET revoked=1 WHERE seq=1", [])?;
    assert_eq!(live(&m.db)?, 0);
    Ok(())
}

#[test]
fn sqlite_full_retry() -> Result<()> {
    let dir = Temp::new()?;
    let db = dir.0.join("client.db");
    let path = db.to_str().unwrap();
    let mut m = open(path, true)?;
    assert!(dir.0.join("attachments").is_dir());
    // 只限制本连接可增长的页数，不填满机器磁盘。
    let pages: i64 = m.db.query_row("PRAGMA page_count", [], |r| r.get(0))?;
    let cap: i64 =
        m.db.query_row(&format!("PRAGMA max_page_count={pages}"), [], |r| r.get(0))?;
    assert_eq!(cap, pages);
    let failed = call(&mut m, "sync", json!({"ids":[ROOM]}))?;
    assert_eq!(failed["failed"][0]["code"], "storage");
    drop(m);
    let mut m = open(path, true)?;
    assert!(call(&mut m, "messages.get", json!({"id":MSG}))?.is_null());
    assert_eq!(
        call(&mut m, "sync", json!({"ids":[ROOM]}))?["failed"],
        json!([])
    );
    assert_eq!(call(&mut m, "messages.get", json!({"id":MSG}))?["seq"], 1);
    Ok(())
}

#[test]
fn restart_after_commit() -> Result<()> {
    const CHILD: &str = "MAGICCHAT_TEMP_MIGRATION_CHILD";
    if env::var_os(CHILD).as_deref() == Some(env::current_dir()?.as_os_str()) {
        let path = env::current_dir()?.join("client.db");
        fs::File::create_new(&path)?;
        let mut m = open(path.to_str().unwrap(), true)?;
        assert_eq!(
            call(&mut m, "sync", json!({"ids":[ROOM]}))?["failed"],
            json!([])
        );
        // 不运行 Rust 析构，不关闭连接，模拟提交后上层还没记断点就退出。
        std::process::exit(73);
    }
    let dir = Temp::new()?;
    let status = Command::new(env::current_exe()?)
        .args(["--exact", "migration_tests::restart_after_commit"])
        .env(CHILD, dir.0.canonicalize()?)
        .current_dir(&dir.0)
        .status()?;
    assert_eq!(status.code(), Some(73));
    assert!(dir.0.join("client.db-wal").exists());
    let db = dir.0.join("client.db");
    let mut m = open(db.to_str().unwrap(), false)?;
    assert_eq!(call(&mut m, "messages.get", json!({"id":MSG}))?["seq"], 1);
    drop(m);
    let mut m = open(db.to_str().unwrap(), true)?;
    assert_eq!(
        call(&mut m, "sync", json!({"ids":[ROOM]}))?["failed"],
        json!([])
    );
    assert_eq!(
        call(&mut m, "storage.usage", json!({}))?["history"]["count"],
        1
    );
    Ok(())
}

#[test]
fn native_content_versions_survive_stale_pages_and_restart() -> Result<()> {
    let directory = Temp::new()?;
    let path = directory.0.join("client.db");
    let path = path.to_str().unwrap();
    let mut machine = open(path, true)?;
    assert_eq!(
        call(&mut machine, "sync", json!({"ids":[ROOM]}))?["failed"],
        json!([])
    );
    machine.db.execute(
        "UPDATE messages SET data=json_set(data,'$.content_version',3,'$.body',json(?),'$.summary','latest')",
        [json!({"type":"text","content":"latest"}).to_string()],
    )?;
    let page = call(
        &mut machine,
        "messages.list",
        json!({"conversationId":ROOM,"refresh":true}),
    )?;
    assert_eq!(page["messages"][0]["content_version"], 3);
    assert_eq!(page["messages"][0]["body"]["content"], "latest");
    drop(machine);
    let mut machine = open(path, false)?;
    let message = call(&mut machine, "messages.get", json!({"id":MSG}))?;
    assert_eq!(message["content_version"], 3);
    assert_eq!(message["summary"], "latest");
    Ok(())
}
