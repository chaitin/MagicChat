//! 仅在线读取的服务端快照，共用权限代次检查与分页约束。
mod messages;
mod topics;
use super::*;

fn only_fields(a: &Value, allowed: &[&str]) -> Result<()> {
    if !a
        .as_object()
        .is_some_and(|map| map.keys().all(|k| allowed.contains(&k.as_str())))
    {
        return Err("invalid_arguments".into());
    }
    Ok(())
}

fn page_limit(a: &Value) -> Result<usize> {
    match a.get("limit") {
        None => Ok(50),
        Some(v) => v
            .as_u64()
            .filter(|n| (1..=100).contains(n))
            .map(|n| n as usize)
            .ok_or_else(|| "invalid_range".into()),
    }
}
fn cursor(v: &Value) -> Result<Option<&str>> {
    if v.is_null() {
        return Ok(None);
    }
    let s = v
        .as_str()
        .filter(|s| {
            !s.is_empty()
                && s.len() <= 2048
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        })
        .ok_or("invalid_cursor")?;
    Ok(Some(s))
}
fn page(mut data: Value, key: &str, limit: usize, previous: Option<&str>) -> Result {
    let items = array(&data[key])?;
    let next = cursor(&data["next_cursor"]).map_err(|_| "bad_response")?;
    if items.len() > limit || (next.is_some() && (items.is_empty() || next == previous)) {
        return Err("bad_response".into());
    }
    let mut result = json!({"nextCursor":next});
    result["items"] = data[key].take();
    Ok(result)
}
fn sender(v: &Value) -> bool {
    matches!(v["type"].as_str(), Some("user" | "app")) && id(v, "id").is_ok()
}
impl Client {
    // 云端快照不是连续的消息窗口，也不是 V2 会话状态。只读返回，不写库、不推进游标。
    async fn history_get(&self, path: &str) -> Result {
        let generation = self.conversations.borrow().generation;
        let data = self.http("GET", path, Value::Null, self.priority).await?;
        if generation != self.conversations.borrow().generation || !self.online.get() {
            return Err("stale_response".into());
        }
        Ok(data)
    }
    fn check_visible(&self, cid: &str, seq: i64) -> Result<()> {
        if self
            .conversations
            .borrow()
            .data
            .get(cid)
            .is_some_and(|s| s["history_visible_from_seq"].as_i64() > Some(seq))
        {
            return Err("stale_response".into());
        }
        Ok(())
    }
}
