//! 桥接与服务端 JSON 共用的基础字段校验。业务字段由各领域检查。
use super::{Result, Value};
pub(crate) const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;

pub(crate) fn text(v: &Value, k: &str) -> Result<String> {
    v[k].as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| format!("invalid_{k}"))
}
pub(crate) fn uuid(s: &str) -> Result<String> {
    if s.len() != 36
        || !s.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
    {
        return Err("invalid_id".into());
    }
    Ok(s.to_ascii_lowercase())
}

pub(crate) fn id(v: &Value, k: &str) -> Result<String> {
    uuid(&text(v, k)?)
}
pub(crate) fn seq(v: &Value) -> Result<i64> {
    v.as_i64()
        .filter(|x| (0..=MAX_SAFE_INTEGER).contains(x))
        .ok_or_else(|| "invalid_sequence".into())
}
pub(crate) fn array(v: &Value) -> Result<&Vec<Value>> {
    v.as_array().ok_or_else(|| "bad_response".into())
}
