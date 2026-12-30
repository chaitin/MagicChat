use super::*;
use std::{
    collections::HashMap,
    ffi::{c_char, CStr, CString},
    sync::{
        atomic::{AtomicI64, Ordering},
        Arc, Mutex, OnceLock,
    },
};

// 只在创建或查找句柄时持有全局锁；各实例独立执行，不持有数据库。
struct Handle {
    path: String,
    machine: Mutex<Machine>,
}
fn handles() -> &'static Mutex<HashMap<i64, Arc<Handle>>> {
    static HANDLES: OnceLock<Mutex<HashMap<i64, Arc<Handle>>>> = OnceLock::new();
    HANDLES.get_or_init(Default::default)
}
fn open(path: &str) -> Result<i64> {
    static NEXT: AtomicI64 = AtomicI64::new(1);
    let machine = Machine::open(path)?;
    let mut registry = handles().lock().map_err(|_| "closed")?;
    if registry.values().any(|h| h.path == path) {
        return Err("account_busy".into());
    }
    let key = NEXT.fetch_add(1, Ordering::Relaxed);
    registry.insert(
        key,
        Arc::new(Handle {
            path: path.into(),
            machine: Mutex::new(machine),
        }),
    );
    Ok(key)
}
fn dispatch(key: i64, bytes: &[u8]) -> Result<Vec<u8>> {
    let h = handles()
        .lock()
        .map_err(|_| "closed")?
        .get(&key)
        .cloned()
        .ok_or("closed")?;
    let mut machine = h.machine.lock().map_err(|_| "closed")?;
    let frames = machine.pump(serde_json::from_slice(bytes)?)?;
    Ok(serde_json::to_vec(&frames)?)
}
fn response(key: i64, bytes: &[u8]) -> Vec<u8> {
    dispatch(key, bytes).unwrap_or_else(|_| br#"[{"t":"fatal","error":"native_failure"}]"#.to_vec())
}
#[no_mangle]
pub extern "C" fn mci_close(key: i64) {
    if let Ok(mut registry) = handles().lock() {
        registry.remove(&key);
    }
}

/// # Safety
/// path 必须是调用期有效、以零结尾的 UTF-8 路径。
#[no_mangle]
pub unsafe extern "C" fn mci_open(path: *const c_char) -> i64 {
    if path.is_null() {
        return 0;
    }
    CStr::from_ptr(path)
        .to_str()
        .ok()
        .and_then(|s| open(s).ok())
        .unwrap_or(0)
}
/// # Safety
/// input 必须为有效的 UTF-8 C 字符串。结果交由 mci_free 释放一次。
#[no_mangle]
pub unsafe extern "C" fn mci_dispatch(key: i64, input: *const c_char) -> *mut c_char {
    if input.is_null() {
        return std::ptr::null_mut();
    }
    CString::new(response(key, CStr::from_ptr(input).to_bytes()))
        .map(CString::into_raw)
        .unwrap_or(std::ptr::null_mut())
}
/// # Safety
/// 只接受 mci_dispatch 返回且尚未释放的指针。
#[no_mangle]
pub unsafe extern "C" fn mci_free(ptr: *mut c_char) {
    if !ptr.is_null() {
        drop(CString::from_raw(ptr))
    }
}

#[cfg(target_os = "android")]
mod android {
    use super::*;
    use jni::{
        objects::{JByteArray, JObject, JString},
        sys::{jbyteArray, jlong},
        JNIEnv,
    };
    #[no_mangle]
    pub extern "system" fn Java_cloud_baizhi_integrations_Core_open(
        mut env: JNIEnv,
        _: JObject,
        scope: JString,
    ) -> jlong {
        env.get_string(&scope)
            .ok()
            .and_then(|v| open(&String::from(v)).ok())
            .unwrap_or(0)
    }
    #[no_mangle]
    pub extern "system" fn Java_cloud_baizhi_integrations_Core_dispatch(
        env: JNIEnv,
        _: JObject,
        key: jlong,
        input: JByteArray,
    ) -> jbyteArray {
        env.convert_byte_array(input)
            .and_then(|v| env.byte_array_from_slice(&response(key, &v)))
            .map(|a| a.into_raw())
            .unwrap_or(std::ptr::null_mut())
    }
    #[no_mangle]
    pub extern "system" fn Java_cloud_baizhi_integrations_Core_close(
        _: JNIEnv,
        _: JObject,
        key: jlong,
    ) {
        mci_close(key)
    }
}

#[test]
fn instances_are_exclusive_and_closed_handles_cannot_reopen() {
    let a = open("account-a").unwrap();
    assert!(open("account-a").is_err());
    let b = open("account-b").unwrap();
    let start = br#"{"t":"call","id":1,"op":"integrations.start","args":{"serverId":"s","serverUrl":"https://example.invalid","userId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}}"#;
    let result: Value = serde_json::from_slice(&dispatch(a, start).unwrap()).unwrap();
    assert_eq!(result[0]["t"], "reply");
    assert!(result[0].get("error").is_none());
    let command = br#"{"t":"call","id":2,"op":"messages.list","args":{}}"#;
    let unopened: Value = serde_json::from_slice(&dispatch(b, command).unwrap()).unwrap();
    assert_eq!(unopened[0]["error"], "not_started");
    let wrong_domain: Value = serde_json::from_slice(&dispatch(a, command).unwrap()).unwrap();
    assert!(wrong_domain[0]["error"].is_string());
    mci_close(a);
    assert!(dispatch(a, start).is_err());
    let reopened = open("account-a").unwrap();
    mci_close(reopened);
    mci_close(b);
}
