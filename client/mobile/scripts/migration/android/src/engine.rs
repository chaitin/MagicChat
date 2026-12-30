use super::{require, text, Result};
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    ffi::{c_char, CStr, CString},
    fs,
    path::Path,
};

// 与移动 SDK 的 MagicChatCore.h 一致，打开、调度和关闭均在同一工作线程。
extern "C" {
    fn dbsdk_open(path: *const c_char) -> i64;
    fn dbsdk_dispatch(key: i64, input: *const c_char) -> *mut c_char;
    fn dbsdk_free(result: *mut c_char);
    fn dbsdk_close(key: i64);
}

pub struct Engine<'a> {
    handle: i64,
    profile: &'a Value,
    dir: &'a Path,
    online: bool,
    mismatch: bool,
    authorized: bool,
    issued: bool,
}

impl Drop for Engine<'_> {
    fn drop(&mut self) {
        unsafe { dbsdk_close(self.handle) }
    }
}

impl<'a> Engine<'a> {
    pub fn open(dir: &'a Path, profile: &'a Value, online: bool, mismatch: bool) -> Result<Self> {
        if online {
            fs::create_dir_all(dir)?;
        }
        let db = dir.join("client.db");
        require(online || db.is_file())?;
        let path = CString::new(db.to_str().ok_or("路径无效")?)?;
        let handle = unsafe { dbsdk_open(path.as_ptr()) };
        require(handle != 0)?;
        let mut engine = Self {
            handle,
            profile,
            dir,
            online,
            mismatch,
            authorized: false,
            issued: false,
        };
        let start = engine.call(
            "migration.start",
            json!({"userId":profile["userId"],"online":online}),
        )?;
        require(start["userId"] == profile["userId"])?;
        Ok(engine)
    }

    fn frames(&self, packet: Value) -> Result<Vec<Value>> {
        let input = CString::new(packet.to_string())?;
        let output = unsafe { dbsdk_dispatch(self.handle, input.as_ptr()) };
        require(!output.is_null())?;
        let parsed = unsafe { serde_json::from_slice(CStr::from_ptr(output).to_bytes()) };
        unsafe { dbsdk_free(output) };
        Ok(parsed?)
    }

    pub fn call(&mut self, op: &str, args: Value) -> Result<Value> {
        let mut queue =
            VecDeque::from(self.frames(json!({"t":"call","id":1,"op":op,"args":args}))?);
        let mut response = None;
        while let Some(frame) = queue.pop_front() {
            match text(&frame["t"])? {
                "io" if self.online => {
                    let result = self.reply(text(&frame["op"])?, &frame["args"])?;
                    queue.extend(self.frames(json!({"t":"done","id":frame["id"],"value":result}))?);
                }
                "event" => {}
                "reply" => {
                    if let Some(code) = frame["error"].as_str() {
                        return Err(code.to_owned().into());
                    }
                    response = Some(frame["value"].clone());
                }
                _ => return Err("出现意外请求".into()),
            }
        }
        response.ok_or_else(|| "缺少回执".into())
    }

    fn reply(&mut self, op: &str, a: &Value) -> Result<Value> {
        if op == "delay" {
            return Ok(Value::Null);
        }
        if op == "files" && a["action"] == "download" && self.issued {
            let id = text(&a["fileId"])?;
            require(
                id == "00000000-0000-4000-8000-000000000503"
                    && a["sizeBytes"] == 4
                    && a["url"] == "fixture:video",
            )?;
            fs::write(
                self.dir.join("attachments").join(format!("{id}.part")),
                b"SDK!",
            )?;
            self.issued = false;
            return Ok(json!({"sizeBytes":4}));
        }
        require(op == "http")?;
        let state = &self.profile["state"];
        let payload = match (text(&a["method"])?, text(&a["path"])?) {
            ("GET", "/me") => {
                self.authorized = !self.mismatch;
                let uid = if self.mismatch {
                    "00000000-0000-4000-8000-000000000099"
                } else {
                    text(&self.profile["userId"])?
                };
                json!({"user":{"id":uid}})
            }
            _ if !self.authorized => return Err("身份未确认".into()),
            ("GET", p) if p.starts_with("/v2/sync/state?ids=") => {
                let requested = p
                    .split("ids=")
                    .nth(1)
                    .ok_or("缺少范围")?
                    .split('&')
                    .next()
                    .unwrap_or("");
                let rows: Vec<_> = requested
                    .split(',')
                    .map(|id| {
                        if state["id"] == id {
                            state.clone()
                        } else {
                            json!({"id":id,"error":{"code":"conversation_unavailable"}})
                        }
                    })
                    .collect();
                json!({"conversations":rows,"has_more":false})
            }
            ("POST", "/v2/sync/messages") => {
                let q = &a["body"]["conversations"][0];
                require(q["id"] == state["id"])?;
                let rows: Vec<_> = self.profile["records"]
                    .as_array()
                    .ok_or("记录缺失")?
                    .iter()
                    .filter(|m| {
                        q["seqs"].as_array().map_or(true, |s| s.contains(&m["seq"]))
                            && m["seq"].as_u64() > q["after_seq"].as_u64()
                    })
                    .collect();
                json!({"conversations":[{"id":state["id"],"messages":rows,"page":{"next_seq":state["last_message_seq"],"through_seq":state["last_message_seq"],"has_more_before":false}}]})
            }
            ("POST", "/temporary-files/read-urls") => {
                let id = &a["body"]["file_ids"][0];
                require(self.profile["files"].as_array().is_some_and(|files| {
                    files
                        .iter()
                        .any(|f| f["available"] == true && f["fileId"] == *id)
                }))?;
                self.issued = true;
                json!({"urls":[{"file_id":id,"size_bytes":4,"url":"fixture:video"}]})
            }
            _ => return Err("非白名单请求".into()),
        };
        Ok(Value::String(
            json!({"success":true,"data":payload}).to_string(),
        ))
    }
}
