//! 本地消息查询、可靠发送和事务合并。跨模块共用的行映射在 repository。
use super::*;
mod actions;
mod admission;
mod commit;
mod forward;
mod outbox;
mod query;
mod receipt;
mod ui_choices;

mod repository;
mod search;
mod summary;
pub use summary::format_message_summary;
pub(crate) use summary::{conversation_summary, mention_at, preview_body, summary_text};
mod window;
pub(crate) use admission::Outbox;
use store::{blob, decode, sql};

const MAX_SEQ: i64 = 9_007_199_254_740_991;
use repository::{record, save_message, FIELDS};
