use super::{engine::Engine, require, text, Result};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{collections::BTreeSet, fs, path::Path};

// 只接受签名包内固定演练集。读取沙箱中 01 实际留下的账号分区、消息身份和引用；不搬正文或游标。
fn references(db: &Connection, p: &Value) -> Result<Vec<Value>> {
    let mut query = db.prepare(
        "SELECT m.payload_json,m.conversation_id,m.message_id,m.seq FROM cached_messages m
        JOIN cached_conversations c USING(server_key,user_id,conversation_id)
        WHERE m.server_key=? AND m.user_id=? AND c.tombstone_at IS NULL
        AND strftime('%Y',m.created_at) BETWEEN '2025' AND '2026' ORDER BY m.seq",
    )?;
    let mut cursor = query.query(params![text(&p["serverKey"])?, text(&p["userId"])?])?;
    let mut refs = Vec::new();
    while let Some(row) = cursor.next()? {
        let Ok(v) = serde_json::from_str::<Value>(&row.get::<_, String>(0)?) else {
            continue;
        };
        if v["conversationId"] == row.get::<_, String>(1)?
            && v["id"] == row.get::<_, String>(2)?
            && v["seq"] == row.get::<_, i64>(3)?
            && v["body"]["type"] != "revoked"
        {
            refs.push(json!({"room":v["conversationId"],"id":v["id"],"seq":v["seq"],"file":v["body"]["fileId"]}));
        }
    }
    Ok(refs)
}

fn rebuild(dir: &Path, p: &Value, refs: &[Value]) -> Result<()> {
    let mut sdk = Engine::open(dir, p, true, false)?;
    let rooms = refs
        .iter()
        .map(|v| text(&v["room"]))
        .collect::<Result<BTreeSet<_>>>()?;
    require(!rooms.is_empty())?;
    let sync = sdk.call("sync", json!({"ids":rooms,"targeted":true}))?;
    require(sync["failed"] == json!([]))?;
    for file in p["files"].as_array().ok_or("附件清单无效")? {
        if file["available"] != true {
            continue;
        }
        let link = refs
            .iter()
            .find(|v| v["file"] == file["fileId"])
            .ok_or("未找到合法引用")?;
        let restored = sdk.call(
            "migration.cache",
            json!({"conversationId":link["room"],"messageId":link["id"],"fileId":link["file"]}),
        )?;
        require(restored["sizeBytes"] == file["sizeBytes"])?;
    }
    Ok(())
}

fn verify(dir: &Path, p: &Value, refs: &[Value]) -> Result<[usize; 4]> {
    let mut sdk = Engine::open(dir, p, false, false)?;
    let actual = sdk.call(
        "messages.list",
        json!({"conversationId":p["state"]["id"],"limit":100,"localOnly":true}),
    )?;
    let records = p["records"].as_array().ok_or("缺少校准基准")?;
    let rows = actual["messages"].as_array().ok_or("缺少本地历史")?;
    require(records.len() == rows.len())?;
    for (m, expected) in rows.iter().zip(records) {
        require(
            m["id"] == expected["id"]
                && m["seq"] == expected["seq"]
                && m["conversationId"] == expected["conversation_id"]
                && m["body"] == expected["body"]
                && m["revoked_at"] == expected["revoked_at"],
        )?;
    }
    let mut stats = [0; 4];
    for item in refs {
        let m = sdk.call("messages.get", json!({"id":item["id"]}))?;
        if m.is_null() {
            stats[2] += 1;
            continue;
        }
        require(m["conversationId"] == item["room"] && m["seq"] == item["seq"])?;
        if m["revoked_at"].is_null() {
            stats[0] += 1
        } else {
            require(m["body"].is_null())?;
            stats[1] += 1
        }
    }
    let usage = sdk.call("storage.usage", json!({}))?;
    require(usage["history"]["count"] == records.len())?;
    for file in p["files"].as_array().ok_or("文件无效")? {
        let path = dir.join("attachments").join(text(&file["fileId"])?);
        if file["available"] == true {
            require(fs::read(path)? == b"SDK!")?;
            stats[3] += 1;
        } else {
            require(!path.exists())?
        }
    }
    require(usage["attachments"]["video"]["count"] == stats[3])?;
    Ok(stats)
}

pub fn execute(
    root: &Path,
    version: i32,
    sample: &str,
    service: &str,
    old: &Connection,
) -> Result<String> {
    let catalog: Value = serde_json::from_str(service)?;
    let profiles = catalog["profiles"].as_array().ok_or("无模拟服务")?;
    require(profiles.len() == 3)?;
    let db_path = root.join("progress.db");
    if version == 3 && !db_path.is_file() {
        return Ok("停止\n未发现 02 的迁移断点，请按顺序完成演练。".into());
    }
    let log = Connection::open(db_path)?;
    log.execute_batch("CREATE TABLE IF NOT EXISTS phase (account TEXT PRIMARY KEY, sample TEXT NOT NULL, phase INTEGER NOT NULL)")?;
    let mut totals = [0usize; 4];
    for (i, p) in profiles.iter().chain(profiles.first()).enumerate() {
        let checkpoint = i == 3;
        let key = if checkpoint {
            "resume"
        } else {
            text(&p["key"])?
        };
        require(checkpoint || (key.len() == 64 && key.bytes().all(|b| b.is_ascii_hexdigit())))?;
        let dir = root.join("targets").join(key);
        let mut stage: i64 = log.query_row(
            "SELECT COALESCE(MAX(phase),0) FROM phase WHERE account=? AND sample=?",
            params![key, sample],
            |r| r.get(0),
        )?;
        if version == 3 {
            require(stage >= if checkpoint { 2 } else { 3 })?;
        }
        let refs = references(old, p)?;
        if stage == 0 {
            require(!dir.exists())?;
            log.execute("INSERT INTO phase VALUES(?,?,1)", params![key, sample])?;
            stage = 1;
        }
        if stage == 1 {
            rebuild(&dir, p, &refs)?;
            require(
                log.execute(
                    "UPDATE phase SET phase=2 WHERE account=? AND phase=1",
                    [key],
                )? == 1,
            )?;
            stage = 2;
        }
        require(stage == 2 || stage == 3)?;
        // 单独的副本刻意停在新库已提交、离线核验未完成处，不影响主流程。
        if checkpoint && version == 2 {
            require(stage == 2)?;
            continue;
        }
        let verified = verify(&dir, p, &refs)?;
        if stage == 2 {
            require(
                log.execute(
                    "UPDATE phase SET phase=3 WHERE account=? AND phase=2",
                    [key],
                )? == 1,
            )?;
        }
        if !checkpoint {
            for (sum, n) in totals.iter_mut().zip(verified) {
                *sum += n;
            }
        }
    }
    require(totals == [7, 1, 2, 1])?;
    if version == 2 {
        return Ok("迁移核验通过\n3 个账号独立建库 · 7 条旧消息可见\n1 条撤回 · 2 条不可见 · 1 份附件已核验\n恢复副本已停在复核前，请覆盖安装 03。".into());
    }
    let trial = root.join("reject");
    let rejected = Engine::open(&trial, &profiles[0], true, true);
    require(matches!(rejected,Err(e) if e.to_string()=="account_mismatch"))?;
    let db = Connection::open_with_flags(
        trial.join("client.db"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?;
    let tables: i64 = db.query_row(
        "SELECT count(*) FROM sqlite_master WHERE type='table'",
        [],
        |r| r.get(0),
    )?;
    require(tables == 0)?;
    let count: i64 = old.query_row("SELECT count(*) FROM cached_messages", [], |r| r.get(0))?;
    require(count == 14)?;
    Ok("恢复核验通过\n主库离线复核通过 · 重复重建 0 次\n恢复副本已完成 · 错误身份已拦截\n失败分支只读回查：旧库 14 条仍在。".into())
}
