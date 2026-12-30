#![cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
mod apps;
mod attachments;
mod business;
mod client;
mod contacts;
mod conversations;
mod dispatch;
mod drafts;
mod files;
mod groups;
mod history;
mod integrations;
mod messages;
mod migration;
pub use messages::format_message_summary;
mod protocol;
mod realtime;
mod runtime;
mod scheduler;
mod stickers;
mod storage;
mod store;
mod sync;
mod wasm;

use client::Client;
use protocol::{array, id, seq, text, uuid};

use futures::{channel::oneshot, lock::Mutex};
use serde_json::{json, Value};
use std::{
    cell::{Cell, RefCell},
    collections::{HashMap, HashSet},
};

type Result<T = Value> = std::result::Result<T, String>;
const HIGH: usize = 0;
const NORMAL: usize = 1;
const LOW: usize = 2;
