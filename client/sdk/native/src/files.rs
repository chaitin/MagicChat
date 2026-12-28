use super::*;
use std::collections::HashSet;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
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

pub(super) fn static_avatar(folder: &Path, args: &Value) -> bool {
    let Ok(id) = key(&args["fileId"]) else {
        return false;
    };
    let part = folder.join(format!("{id}.part"));
    let Ok(meta) = fs::symlink_metadata(&part) else {
        return false;
    };
    if !meta.is_file() || Some(meta.len()) != args["sizeBytes"].as_u64() {
        return false;
    }
    let Ok(mut input) = fs::File::open(part) else {
        return false;
    };
    let mut head = [0; 32];
    if input.read_exact(&mut head).is_err() {
        return false;
    }
    match args["contentType"].as_str() {
        Some("image/jpeg") => head.starts_with(&[0xff, 0xd8, 0xff]),
        Some("image/webp") => match &head[12..16] {
            b"VP8 " | b"VP8L" => true,
            b"VP8X" => head[20] & 2 == 0,
            _ => false,
        },
        Some("image/png") => {
            // APNG 的 acTL 必须在第一个 IDAT 之前；按块跳过元数据，不扫描像素。
            let mut offset = 8;
            for _ in 0..128 {
                let mut chunk = [0; 8];
                if offset + 12 > meta.len()
                    || input.seek(SeekFrom::Start(offset)).is_err()
                    || input.read_exact(&mut chunk).is_err()
                {
                    return false;
                }
                offset += 12 + u32::from_be_bytes(chunk[..4].try_into().unwrap()) as u64;
                if offset > meta.len() {
                    return false;
                }
                match &chunk[4..] {
                    b"IDAT" => return true,
                    b"acTL" | b"IEND" => return false,
                    _ => (),
                }
            }
            false
        }
        Some("image/avif") => {
            // 主品牌或兼容品牌中存在 avis 表示图像序列。
            let length = u32::from_be_bytes(head[..4].try_into().unwrap()) as usize;
            if !(16..=1024).contains(&length) || &head[4..12] != b"ftypavif" {
                return false;
            }
            let mut brands = vec![0; length - 16];
            input.seek(SeekFrom::Start(16)).is_ok()
                && input.read_exact(&mut brands).is_ok()
                && !brands.chunks(4).any(|b| b == b"avis")
        }
        _ => false,
    }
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
                    .or_else(|| name.strip_suffix(".thumb"))
                    .or_else(|| name.strip_suffix(".multipart"))
                    .unwrap_or(&name);
                if valid(stem) && !keep.contains(name.as_ref()) && entry.file_type()?.is_file() {
                    remove(entry.path())?;
                }
            }
        }
        Some("preview") => {
            let source = folder.join(format!("{}.upload", key(&a["source"])?));
            let dest = folder.join(key(&a["fileId"])?);
            if stat(&source, false)?["sizeBytes"] != a["sizeBytes"] {
                return Err("size_mismatch".into());
            }
            fs::hard_link(source, &dest)?;
            return stat(&dest, true);
        }
        Some("avatarText") => {
            let part = folder.join(format!("{}.part", key(&a["fileId"])?));
            let size = a["sizeBytes"].as_u64().ok_or("invalid_size")?;
            if size > 256 * 1024 || stat(&part, false)?["sizeBytes"] != size {
                return Err("invalid_size".into());
            }
            // 与浏览器一样保留 BOM，完整字节长度由内核复核，非法 UTF-8 不交给绘制层。
            return Ok(String::from_utf8(fs::read(part)?)
                .map(Value::String)
                .unwrap_or(Value::Null));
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
fn avatar_animation_and_interrupted_thumbnail() -> Result<()> {
    let folder = std::env::temp_dir().join(format!(
        "sdk-avatar-{}-{}",
        std::process::id(),
        SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos()
    ));
    fs::create_dir(&folder)?;
    let id = "e5000000-0000-4000-8000-000000000002";
    let check = |mime: &str, bytes: &[u8]| -> Result<bool> {
        fs::write(folder.join(format!("{id}.part")), bytes)?;
        Ok(static_avatar(
            &folder,
            &json!({"fileId":id, "contentType":mime, "sizeBytes":bytes.len()}),
        ))
    };
    let mut png = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
    png.extend([0; 17]);
    png.extend(b"\0\0\0\x04tEXtacTL\0\0\0\0");
    let body = b"\0\0\0\0IDAT\0\0\0\0";
    assert!(check("image/png", &[&png[..], body].concat())?);
    png.extend(b"\0\0\0\x08acTL");
    png.extend([0; 12]);
    assert!(!check("image/png", &[&png[..], body].concat())?);
    let mut webp = *b"RIFF\x18\0\0\0WEBPVP8X\x0a\0\0\0\x10\0\0\0\0\0\0\0\0\0\0\0";
    assert!(check("image/webp", &webp)?);
    webp[20] |= 2;
    assert!(!check("image/webp", &webp)?);
    assert!(!check(
        "image/avif",
        b"\0\0\0\x18ftypavif\0\0\0\0mif1avis\0\0\0\0mdat"
    )?);
    fs::write(folder.join(format!("{id}.thumb")), b"incomplete")?;
    execute(&folder, &json!({"action":"sweep","uploads":[],"cached":[]}))?;
    fs::remove_dir(folder)?;
    Ok(())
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
    let svg = "<svg><title>头像</title></svg>";
    fs::write(folder.join(format!("{id}.part")), svg)?;
    let read = json!({"action":"avatarText","fileId":id,"sizeBytes":svg.len()});
    assert_eq!(execute(&folder, &read)?, svg);
    fs::write(folder.join(format!("{id}.part")), b"abcd")?;
    assert!(execute(&folder, &read).is_err());
    let mut args = json!({"action":"commit","fileId":id,"source":id,"sizeBytes":5});
    assert!(execute(&folder, &args).is_err());
    assert!(!folder.join(id).exists());
    args["sizeBytes"] = json!(4);
    assert_eq!(execute(&folder, &args)?["sizeBytes"], 4);
    let local = "e5000000-0000-4000-8000-000000000002";
    fs::write(folder.join(format!("{id}.upload")), b"held")?;
    let preview = json!({"action":"preview","source":id,"fileId":local,"sizeBytes":4});
    assert_eq!(execute(&folder, &preview)?["sizeBytes"], 4);
    fs::remove_file(folder.join(format!("{id}.upload")))?;
    assert_eq!(fs::read(folder.join(local))?, b"held");
    assert!(execute(&folder, &json!({"action":"remove","ids":["../foo"]})).is_err());
    execute(&folder, &sweep)?;
    fs::remove_dir(folder)?;
    Ok(())
}
