mod events;
use super::*;
use crate::conversations::reads;
mod device;
mod notifications;
mod typing;
use std::collections::BTreeSet;

#[derive(Default)]
pub(crate) struct Live {
    typing: typing::Typing,
    notifications_disabled: Cell<bool>,
    device: device::Device,
    epoch: Cell<u64>,
    failures: Cell<u32>,
    connected: Cell<bool>,
    connection_id: Cell<u64>,
    dirty: RefCell<BTreeSet<String>>,
    draining: Cell<bool>,
}
impl Client {
    pub(crate) fn expire(&self) {
        if self.ready.replace(false) {
            self.set_online(false);
            self.emit("auth.expired", Value::Null);
        }
    }
    pub(crate) fn set_online(&self, online: bool) {
        // 首次离线启动也要发布初值，之后只有实际变化才开启新的联网周期。
        if self.live.epoch.get() != 0 && self.online.get() == online {
            return;
        }
        self.begin_connection_cycle(online);
    }
    pub(crate) fn reconnect(&self) -> Result {
        if !self.online.get() {
            return Err("offline".into());
        }
        self.begin_connection_cycle(true);
        Ok(Value::Null)
    }
    fn begin_connection_cycle(&self, online: bool) {
        self.reset_typing();
        self.online.set(online);
        if online {
            self.profiles.borrow_mut().mark_for_validation();
        }
        self.reset_presence();
        self.live.connected.set(false);
        let epoch = self.live.epoch.get() + 1;
        self.live.epoch.set(epoch);
        self.live.failures.set(0);
        self.device_connection();
        if !online {
            self.stop_transfers();
            self.stop_sticker_transfers();
            self.live.dirty.borrow_mut().clear();
        }
        let c = self.clone();
        self.spawn(async move {
            if !online {
                let _ = c.io("disconnect", Value::Null).await;
                // 快速切回在线时，上一轮的断开回执不能覆盖新连接状态。
                if c.live.epoch.get() == epoch {
                    c.emit("connection.changed", json!("offline"));
                }
                return;
            }
            if c.live.epoch.get() != epoch {
                return;
            }
            c.emit("connection.changed", json!("connecting"));
            c.resume_sends();
            c.resume_reads();
            c.connect_socket(epoch);
            // HTTP 恢复绑定到联网周期，不能因 WS 反复握手失败而取消。
            let mut interval = 2000;
            while c.online.get() && c.live.epoch.get() == epoch {
                let _ = c.io("delay", json!(interval)).await;
                if c.live.epoch.get() != epoch {
                    break;
                }
                if !c.live.connected.get() {
                    if let Err(code) = c.at(LOW).synchronize(vec![], LOW).await {
                        c.emit("sync.failed", json!({"code":code}));
                    }
                } else if c.live.device.foreground.get() != Some(false) {
                    if let Err(code) = c.at(LOW).reconcile_loaded_ui(LOW).await {
                        c.emit("sync.failed", json!({"code":code}));
                    }
                }
                interval = 30000;
            }
        });
    }
    fn connect_socket(&self, epoch: u64) {
        let c = self.clone();
        self.spawn(async move {
            if c.live.epoch.get() == epoch
                && c.io("connect", Value::Null).await.is_err()
                && c.live.epoch.get() == epoch
            {
                c.disconnected();
            }
        });
    }
    fn resync(&self) {
        let c = self.clone();
        self.spawn(async move {
            let mut delay = 1000;
            let epoch = c.live.epoch.get();
            while c.online.get() && c.live.connected.get() && epoch == c.live.epoch.get() {
                match c.at(LOW).synchronize(vec![], LOW).await {
                    Ok(report) if report["failed"].as_array().is_some_and(Vec::is_empty) => break,
                    Err(code) => c.emit("sync.failed", json!({"code":code})),
                    _ => {}
                }
                let _ = c.io("delay", json!(delay)).await;
                delay = (delay * 2).min(30000);
            }
        });
    }
    pub(crate) fn disconnected(&self) {
        self.reset_typing();
        if !self.online.get() {
            return;
        }
        self.reset_presence();
        self.live.connected.set(false);
        self.device_connection();
        self.emit("connection.changed", json!("disconnected"));
        let epoch = self.live.epoch.get();
        let n = self.live.failures.get().min(6);
        self.live.failures.set(n + 1);
        let c = self.clone();
        self.spawn(async move {
            let _ = c.io("delay", json!(500 << n)).await;
            if c.live.epoch.get() == epoch && c.online.get() && !c.live.connected.get() {
                c.connect_socket(epoch);
            }
        });
    }
    // 话题操作可能同时改变父会话和话题自身。
    pub(crate) fn mark_command_dirty(&self, cid: &str, response: &Value) -> Result<()> {
        if let Some(id) = response["conversation"]["id"].as_str() {
            self.dirty(uuid(id)?);
        }
        self.dirty(cid.to_owned());
        Ok(())
    }
    pub(crate) fn dirty(&self, cid: String) {
        self.live.dirty.borrow_mut().insert(cid);
        if self.live.draining.replace(true) {
            return;
        }
        let c = self.clone();
        self.spawn(async move {
            while c.online.get() && !c.live.dirty.borrow().is_empty() {
                let _ = c.io("delay", json!(15)).await;
                let ids = {
                    let mut q = c.live.dirty.borrow_mut();
                    (0..100).filter_map(|_| q.pop_first()).collect::<Vec<_>>()
                };
                if ids.is_empty() {
                    break;
                }
                match c.synchronize(ids.clone(), NORMAL).await {
                    Ok(report) => {
                        for failure in report["failed"].as_array().into_iter().flatten() {
                            if failure["code"] != "conversation_unavailable" {
                                if let Ok(key) = id(failure, "id") {
                                    c.live.dirty.borrow_mut().insert(key);
                                }
                            }
                        }
                        if report["failed"].as_array().is_some_and(|v| !v.is_empty()) {
                            let _ = c.io("delay", json!(1000)).await;
                        }
                    }
                    Err(code) => {
                        c.emit("sync.failed", json!({"code":code}));
                        // 已拆到单条仍延期，留给下次校准，不让固定批次占住队首。
                        if c.online.get() && code != "deferred" {
                            c.live.dirty.borrow_mut().extend(ids);
                            let _ = c.io("delay", json!(1500)).await;
                        }
                    }
                }
            }
            c.live.draining.set(false);
        });
    }
}
