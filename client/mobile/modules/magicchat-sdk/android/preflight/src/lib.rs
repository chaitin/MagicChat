//! 仅用于获准的 Android 冷启动预检。不是 SDK 业务引擎，不接收任意 SQL、文件名或账号凭据。
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::{
    fs,
    path::{Path, PathBuf},
    time::SystemTime,
};
mod inventory;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn string(v: &Value) -> Result<&str> {
    v.as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "invalid_index".into())
}
fn array(v: &Value) -> Result<&Vec<Value>> {
    v.as_array().ok_or_else(|| "invalid_index".into())
}
fn require(ok: bool) -> Result<()> {
    if ok {
        Ok(())
    } else {
        Err("invalid_index".into())
    }
}
fn uuid(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}

struct Accounts {
    scopes: HashMap<(String, String), String>,
    reauth: usize,
    cleanup: usize,
}

// 只用元数据精确匹配旧分区，不打开 SecureStore，也不在报告里返回 ID、服务器或姓名。
fn accounts(index: &Value, servers: &Value, official: &str) -> Result<Accounts> {
    require(index["version"] == 2 && index["revision"].is_u64())?;
    let mut targets = HashMap::from([("magicchat-official", official)]);
    let mut urls = HashSet::from([official]);
    for server in array(&servers["customServers"])? {
        let id = string(&server["id"])?;
        let url = string(&server["url"])?;
        require(
            !id.starts_with("sdk-debug:")
                && id.trim() == id
                && targets.insert(id, url).is_none()
                && urls.insert(url),
        )?;
    }
    let mut scopes = HashMap::new();
    let mut normalized = HashSet::new();
    let mut seen = HashSet::new();
    let mut reauth = 0;
    for record in array(&index["accounts"])? {
        let server = string(&record["serverId"])?;
        let url = string(&record["url"])?;
        let user = string(&record["userId"])?;
        let id = string(&record["id"])?;
        let raw = format!("{url}\n{user}");
        let encoded = raw
            .as_bytes()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>();
        require(
            uuid(user)
                && targets.get(server) == Some(&url)
                && url.starts_with("https://")
                && !url.contains(['?', '#', '@'])
                && !url.ends_with('/')
                && id == format!("account_v2_{encoded}")
                && seen.insert(id),
        )?;
        require(normalized.insert((server, user.to_ascii_lowercase())))?;
        scopes.insert(
            (json!([server, url]).to_string(), user.to_owned()),
            inventory::cache_hash(&format!("{server}\n{url}")),
        );
        match record.get("status") {
            Some(s) if s == "reauth-required" => reauth += 1,
            Some(s) if s == "ready" => {}
            None => {}
            _ => return Err("invalid_index".into()),
        }
    }
    require(
        index
            .get("activeAccountId")
            .is_some_and(|id| id.is_null() || id.as_str().is_some_and(|key| seen.contains(key))),
    )?;
    let mut cleanup = 0;
    if let Some(pending) = index.get("pendingCredentialCleanup") {
        for item in array(pending)? {
            let id = string(item)?;
            require(id.starts_with("account_v2_") && !seen.contains(id))?;
            cleanup += 1;
        }
    }
    Ok(Accounts {
        scopes,
        reauth,
        cleanup,
    })
}

struct Source {
    path: PathBuf,
    size: u64,
    modified: SystemTime,
    db: Connection,
}

impl Source {
    fn open(root: &Path, relative: &str, version: i64) -> Result<Self> {
        let path = root.join(relative);
        if !path.is_file() || path.canonicalize()? != path {
            return Err("missing_or_invalid".into());
        }
        let stat = path.metadata()?;
        let name = path.to_str().ok_or("bad_path")?;
        if name.contains(['?', '#', '%']) {
            return Err("bad_path".into());
        }
        Self::no_journals(&path)?;
        // 不使用 Android 默认数据库助手：只读且禁止创建 WAL/SHM，不把有日志的主库当作完整快照。
        let db = Connection::open_with_flags(
            format!("file:{name}?mode=ro&immutable=1"),
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI,
        )?;
        db.execute_batch(
            "PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; BEGIN",
        )?;
        let actual: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if actual != version {
            return Err("unsupported_version".into());
        }
        let integrity: String = db.query_row("PRAGMA quick_check(1)", [], |r| r.get(0))?;
        if integrity != "ok" {
            return Err("bad_database".into());
        }
        Ok(Self {
            path,
            db,
            size: stat.len(),
            modified: stat.modified()?,
        })
    }

    fn no_journals(path: &Path) -> Result<()> {
        for suffix in ["-wal", "-shm", "-journal"] {
            let mut name = path.as_os_str().to_owned();
            name.push(suffix);
            match fs::symlink_metadata(name) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Ok(info) if info.is_file() && info.len() == 0 => {}
                _ => return Err("journal_present".into()),
            }
        }
        Ok(())
    }

    fn unchanged(&self) -> Result<()> {
        Self::no_journals(&self.path)?;
        let current = self.path.metadata()?;
        if self.path.canonicalize()? != self.path
            || current.len() != self.size
            || current.modified()? != self.modified
        {
            return Err("changed".into());
        }
        Ok(())
    }

    fn index(&self, key: &str) -> Result<Option<Value>> {
        let raw: Option<String> = self
            .db
            .query_row(
                "SELECT value FROM catalystLocalStorage WHERE key=?",
                [key],
                |r| r.get(0),
            )
            .optional()?;
        Ok(raw.map(|s| serde_json::from_str(&s)).transpose()?)
    }
}

fn inspect(root: &Path, official: &str, year: i64) -> Result<Value> {
    require((2020..=9999).contains(&year))?;
    let root = root.canonicalize()?;
    let storage = Source::open(&root, "databases/RKStorage", 1)?;
    let index = storage
        .index("@magicchat/account-index/v2")?
        .ok_or("missing_index")?;
    let servers = storage
        .index("@magicchat/servers/v1")?
        .unwrap_or_else(|| json!({"customServers":[]}));
    let accounts = accounts(&index, &servers, official)?;
    let resources = storage.index("@magicchat/resource-cache/v1")?;
    let history = Source::open(&root, "files/SQLite/magicchat-messages-v1.db", 7)?;
    let empty = json!({"version":1,"entries":{}});
    let mut summary = inventory::scan(
        &root,
        &history.db,
        &accounts,
        year,
        resources.as_ref().unwrap_or(&empty),
    )?;
    history.unchanged()?;
    storage.unchanged()?;
    summary["accounts"] = json!(accounts.scopes.len());
    summary["reauth"] = json!(accounts.reauth);
    summary["pendingCleanup"] = json!(accounts.cleanup);
    summary["databaseBytes"] = json!(history.size);
    summary["resourceIndexPresent"] = json!(resources.is_some());
    summary["fromYear"] = json!(year - 1);
    Ok(summary)
}

// 只返回固定汇总或白名单错误码。禁止透传 SQLite、文件系统或 JSON 解析异常。
#[no_mangle]
pub extern "system" fn Java_cloud_baizhi_sdk_LegacyPreflight_inspect(
    mut env: jni::JNIEnv,
    _class: jni::objects::JClass,
    dir: jni::objects::JString,
    official: jni::objects::JString,
    year: i32,
) -> jni::sys::jstring {
    let mut check = || -> Result<Value> {
        let root: String = env.get_string(&dir)?.into();
        let url: String = env.get_string(&official)?.into();
        inspect(Path::new(&root), &url, year.into())
    };
    let reply = match check() {
        Ok(summary) => json!({"status":"inspected","summary":summary}),
        Err(e) => {
            let reason = e.to_string();
            let code = match reason.as_str() {
                "missing_index"
                | "missing_or_invalid"
                | "unsupported_version"
                | "journal_present"
                | "changed"
                | "invalid_index"
                | "bad_database" => reason.as_str(),
                _ => "unreadable",
            };
            json!({"status":"blocked","code":code})
        }
    };
    env.new_string(reply.to_string())
        .map(|s| s.into_raw())
        .unwrap_or(std::ptr::null_mut())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn immutable_snapshot() -> Result<()> {
        let dir = std::env::temp_dir().join(format!(
            "preflight-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)?
                .as_nanos()
        ));
        fs::create_dir(&dir)?;
        let file = dir.join("synthetic.db");
        assert!(Source::open(&dir, "absent.db", 7).is_err() && !dir.join("absent.db").exists());
        let writer = Connection::open(&file)?;
        writer.execute_batch(
            "PRAGMA journal_mode=WAL; PRAGMA user_version=7; CREATE TABLE demo(id INTEGER);",
        )?;
        assert!(
            matches!(Source::open(&dir,"synthetic.db",7),Err(e) if e.to_string()=="journal_present")
        );
        drop(writer);
        let original = fs::read(&file)?;
        let snap = Source::open(&dir, "synthetic.db", 7)?;
        assert!(snap.db.execute("INSERT INTO demo VALUES(1)", []).is_err());
        snap.unchanged()?;
        drop(snap);
        assert_eq!(fs::read_dir(&dir)?.count(), 1);
        assert_eq!(fs::read(file)?, original);
        fs::remove_dir_all(dir)?;
        Ok(())
    }
}
