// 演练直接链接现有移动 SDK，不包含生产 HTTP、WebSocket、认证或推送实现。
extern crate magicchat_mobile as _;
mod engine;
mod upgrade;

use jni::{
    objects::{JClass, JString},
    sys::jstring,
    JNIEnv,
};
use rusqlite::{Connection, OpenFlags};
use serde_json::Value;
use std::{fs, path::Path};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn require(ok: bool) -> Result<()> {
    if ok {
        Ok(())
    } else {
        Err("样本或进度不一致".into())
    }
}

fn text(value: &Value) -> Result<&str> {
    value.as_str().ok_or_else(|| "样本字段无效".into())
}

fn inspect(root: &Path) -> Result<Connection> {
    let source = root.join("source");
    let db = Connection::open_with_flags(
        source.join("magicchat-messages-v1.db"),
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?;
    db.execute_batch("PRAGMA query_only=ON;BEGIN")?;
    let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    let count: i64 = db.query_row("SELECT COUNT(*) FROM cached_messages", [], |r| r.get(0))?;
    let ok: String = db.query_row("PRAGMA quick_check", [], |r| r.get(0))?;
    let index: Value = serde_json::from_slice(&fs::read(source.join("accounts.json"))?)?;
    require(
        version == 7
            && count == 14
            && ok == "ok"
            && index["version"] == 2
            && index["accounts"].as_array().is_some_and(|a| a.len() == 3),
    )?;
    Ok(db)
}

fn run(root: &Path, version: i32, sample: &str, service: &str) -> Result<String> {
    let db = inspect(root)?;
    if matches!(version, 2 | 3) {
        return upgrade::execute(root, version, sample, service, &db);
    }
    require(version == 1)?;
    Ok("旧版样本已就绪\n3 个合成账号 · 14 条消息\nv7 数据库 · 5 份本地附件\n下一步：直接覆盖安装 02，切勿卸载。".into())
}

#[no_mangle]
pub extern "system" fn Java_cloud_baizhi_chat_upgradelab_Lab_run(
    mut env: JNIEnv,
    _class: JClass,
    dir: JString,
    version: i32,
    sample: JString,
    service: JString,
) -> jstring {
    let mut execute = || -> Result<String> {
        let root: String = env.get_string(&dir)?.into();
        let key: String = env.get_string(&sample)?.into();
        let data: String = env.get_string(&service)?.into();
        run(Path::new(&root), version, &key, &data)
    };
    let report = execute().unwrap_or_else(|_| "停止\n未通过样本或进度核验，旧库保持只读。".into());
    env.new_string(report)
        .map(|s| s.into_raw())
        .unwrap_or(std::ptr::null_mut())
}
