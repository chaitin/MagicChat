use super::*;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

fn key(raw: &Value) -> Result<&str> {
    raw.as_str()
        .filter(|s| valid(s))
        .ok_or_else(|| "invalid_id".into())
}
fn valid(name: &str) -> bool {
    name.len() == 36
        && name.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}
fn remove(path: PathBuf) -> Result<()> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
    }
}
fn stat(file: &Path, open: bool) -> Result<Value> {
    let meta = match fs::symlink_metadata(file) {
        Ok(info) if info.is_file() => info,
        Ok(_) => return Ok(Value::Null),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Value::Null),
        Err(e) => return Err(e.into()),
    };
    let mut out = json!({"sizeBytes":meta.len()});
    if open {
        use std::fmt::Write;
        let mut url = String::from("file://");
        for b in file.to_str().ok_or("path")?.bytes() {
            if b.is_ascii_alphanumeric() || b"/-_.~".contains(&b) {
                url.push(b as char)
            } else {
                write!(&mut url, "%{b:02X}")?;
            }
        }
        out["localUri"] = json!(url);
    }
    Ok(out)
}

// 文件路径只由当前数据库目录和 UUID 决定，绝不拼接消息中的文件名。
pub(super) fn execute(folder: &Path, a: &Value) -> Result<Value> {
    let suffix = if a["staged"] == true {
        ".upload"
    } else {
        ".part"
    };
    match a["action"].as_str() {
        Some("sweep") => {
            fs::create_dir_all(folder)?;
            let mut keep = HashSet::new();
            for name in a["uploads"].as_array().ok_or("uploads")? {
                keep.insert(format!("{}.upload", key(name)?));
            }
            for name in a["cached"].as_array().ok_or("cached")? {
                keep.insert(key(name)?.to_string());
            }
            for item in fs::read_dir(folder)? {
                let entry = item?;
                let name = entry.file_name();
                let name = name.to_string_lossy();
                let stem = name
                    .strip_suffix(".upload")
                    .or_else(|| name.strip_suffix(".part"))
                    .or_else(|| name.strip_suffix(".multipart"))
                    .unwrap_or(&name);
                if valid(stem) && !keep.contains(name.as_ref()) && entry.file_type()?.is_file() {
                    remove(entry.path())?;
                }
            }
        }
        Some("stat") => {
            let mut rows = vec![];
            for item in a["items"].as_array().ok_or("items")? {
                rows.push(stat(
                    &folder.join(key(&item["fileId"])?),
                    a["open"] == true,
                )?);
            }
            return Ok(Value::Array(rows));
        }
        Some("remove") => {
            for fid in a["ids"].as_array().ok_or("ids")? {
                remove(folder.join(key(fid)?))?;
            }
        }
        Some("discard") => remove(folder.join(format!("{}{suffix}", key(&a["fileId"])?)))?,
        Some("commit") => {
            let temp = folder.join(format!("{}{suffix}", key(&a["source"])?));
            let file = folder.join(key(&a["fileId"])?);
            if stat(&temp, false)?["sizeBytes"] != a["sizeBytes"] {
                return Err("size_mismatch".into());
            }
            fs::rename(temp, &file)?;
            return stat(&file, true);
        }
        Some("release") => {}
        _ => return Err("unsupported".into()),
    }
    Ok(Value::Null)
}

#[test]
fn native_commit_and_sweep() -> Result<()> {
    let folder = std::env::temp_dir().join(format!(
        "sdk-attachment-{}",
        SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos()
    ));
    let id = "e5000000-0000-4000-8000-000000000001";
    let sweep = json!({"action":"sweep","uploads":[],"cached":[]});
    execute(&folder, &sweep)?;
    fs::write(folder.join(format!("{id}.part")), b"abcd")?;
    let mut args = json!({"action":"commit","fileId":id,"source":id,"sizeBytes":5});
    assert!(execute(&folder, &args).is_err());
    assert!(!folder.join(id).exists());
    args["sizeBytes"] = json!(4);
    assert_eq!(execute(&folder, &args)?["sizeBytes"], 4);
    assert!(execute(&folder, &json!({"action":"remove","ids":["../foo"]})).is_err());
    execute(&folder, &sweep)?;
    fs::remove_dir(folder)?;
    Ok(())
}
