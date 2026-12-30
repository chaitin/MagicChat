use super::*;

// 对齐旧缓存索引的 UTF-16 FNV 路径规则；这是定位键，不是文件内容或访问权限证明。
pub(super) fn cache_hash(s: &str) -> String {
    [0x811c9dc5u32, 0x9e3779b9]
        .iter()
        .map(|&seed| {
            let h = s
                .encode_utf16()
                .fold(seed, |v, b| (v ^ u32::from(b)).wrapping_mul(0x01000193));
            format!("{h:08x}")
        })
        .collect()
}

pub(super) fn scan(
    root: &Path,
    db: &Connection,
    accounts: &Accounts,
    year: i64,
    cache: &Value,
) -> Result<Value> {
    require(cache["version"] == 1)?;
    let entries = cache["entries"].as_object().ok_or("invalid_index")?;
    let mut owners: HashMap<String, HashSet<String>> = HashMap::new();
    let mut stmt=db.prepare("SELECT m.server_key,m.user_id,m.conversation_id,m.message_id,m.seq,
        CAST(strftime('%Y',m.created_at) AS INTEGER),m.payload_json,
        c.conversation_id IS NULL OR c.tombstone_at IS NOT NULL OR
        (c.parent_conversation_id IS NOT NULL AND (p.conversation_id IS NULL OR p.tombstone_at IS NOT NULL))
        FROM cached_messages m LEFT JOIN cached_conversations c USING(server_key,user_id,conversation_id)
        LEFT JOIN cached_conversations p ON p.server_key=c.server_key AND p.user_id=c.user_id AND p.conversation_id=c.parent_conversation_id")?;
    let mut rows = stmt.query([])?;
    let (mut unknown, mut removed, mut broken, mut revoked, mut outside, mut candidates) =
        (0u64, 0u64, 0u64, 0u64, 0u64, 0u64);
    while let Some(row) = rows.next()? {
        let user: String = row.get(1)?;
        let Some(server) = accounts.scopes.get(&(row.get(0)?, user.clone())) else {
            unknown += 1;
            continue;
        };
        if row.get::<_, bool>(7)? {
            removed += 1;
            continue;
        }
        let cid: String = row.get(2)?;
        let mid: String = row.get(3)?;
        let seq: i64 = row.get(4)?;
        let Some(created) = row.get::<_, Option<i64>>(5)? else {
            broken += 1;
            continue;
        };
        let Ok(m) = serde_json::from_str::<Value>(row.get_ref(6)?.as_str()?) else {
            broken += 1;
            continue;
        };
        if !uuid(&cid)
            || !uuid(&mid)
            || seq < 1
            || m["id"] != mid
            || m["conversationId"] != cid
            || m["seq"] != seq
            || !m["body"]["type"].is_string()
            || !m["virtualType"].is_null()
        {
            broken += 1;
            continue;
        }
        if m["body"]["type"] == "revoked" || !m["revokedAt"].is_null() {
            revoked += 1;
            continue;
        }
        if created < year - 1 || created > year {
            outside += 1;
            continue;
        }
        if let Some(kind @ ("file" | "image" | "video" | "voice")) = m["body"]["type"].as_str() {
            let Some(fid) = m["body"]["fileId"].as_str().filter(|s| uuid(s)) else {
                broken += 1;
                continue;
            };
            let identity = if kind == "video" {
                format!("video:{}", json!([user, fid]))
            } else {
                format!("attachment:{fid}")
            };
            let key = format!("{server}:{}", cache_hash(&identity));
            if entries
                .get(&key)
                .is_some_and(|entry| entry["identity"] == identity)
            {
                owners.entry(key).or_default().insert(user);
            }
        }
        candidates += 1;
    }
    let (mut missing, mut invalid, mut orphan, mut shared, mut matched, mut bytes) =
        (0u64, 0u64, 0u64, 0u64, 0u64, 0u64);
    for (key, item) in entries {
        let identity = string(&item["identity"])?;
        if !(identity.starts_with("attachment:") || identity.starts_with("video:")) {
            continue;
        }
        let server = string(&item["serverKey"])?;
        let name = string(&item["fileName"])?;
        let hash = cache_hash(identity);
        if server.len() != 16
            || !server.bytes().all(|b| b.is_ascii_hexdigit())
            || key != &format!("{server}:{hash}")
            || !name.starts_with(&hash)
            || name.contains(['/', '\\', '\0'])
        {
            invalid += 1;
            continue;
        }
        let path = root
            .join("cache/magicchat-resources-v1")
            .join(server)
            .join("files")
            .join(name);
        let stat = match fs::symlink_metadata(&path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                missing += 1;
                continue;
            }
            other => other?,
        };
        if !stat.is_file()
            || path.canonicalize()? != path
            || stat.len() == 0
            || item["sizeBytes"].as_u64() != Some(stat.len())
        {
            invalid += 1;
            continue;
        }
        match owners.get(key).map(HashSet::len) {
            None => orphan += 1,
            Some(1) => {
                matched += 1;
                bytes = bytes.checked_add(stat.len()).ok_or("size_overflow")?;
            }
            _ => shared += 1,
        }
    }
    Ok(
        json!({"messages":{"unmatched":unknown,"removed":removed,"invalid":broken,"revoked":revoked,"outside":outside,"candidates":candidates},
          "attachments":{"missing":missing,"invalid":invalid,"unreferenced":orphan,"shared":shared,"candidates":matched,"candidateBytes":bytes}}),
    )
}
