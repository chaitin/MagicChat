//! 本地消息查询、可靠发送和事务合并。跨模块共用的行映射在 repository。
use super::*;
mod actions;
mod admission;
mod commit;
mod forward;
mod outbox;
mod query;
mod receipt;

mod repository;
mod search;
mod window;
pub(crate) use admission::Outbox;
use store::{blob, decode, sql};

const MAX_SEQ: i64 = 9_007_199_254_740_991;
use repository::{record, save_message, FIELDS};
pub(crate) fn preview(msg: &Value) -> Value {
    if !msg["revoked_at"].is_null() {
        return json!("消息已撤回");
    }
    json!(msg["body"]["content"]
        .as_str()
        .or_else(|| msg["body"]["type"].as_str())
        .unwrap_or("")
        .chars()
        .take(100)
        .collect::<String>())
}
