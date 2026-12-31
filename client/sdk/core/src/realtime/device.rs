use super::*;
use futures::future::{select, Either};

#[derive(Default)]
pub(super) struct Device {
    platform: Cell<Option<&'static str>>,
    pub(super) foreground: Cell<Option<bool>>,
    pending: Cell<Option<bool>>,
    running: Cell<bool>,
    heartbeat: Cell<bool>,
    last: Cell<Option<bool>>,
    drained: RefCell<Vec<oneshot::Sender<()>>>,
    changes: Cell<u64>,
}
impl Client {
    pub(crate) fn set_platform(&self, value: &Value) {
        self.live.device.platform.set(match value.as_str() {
            Some("android") => Some("android"),
            Some("ios") => Some("ios"),
            Some("desktop") => Some("desktop"),
            _ => None,
        });
    }
    pub(super) fn foreground(&self) -> bool {
        self.live.device.foreground.get() == Some(true)
    }
    pub(super) fn device_connection(&self) {
        let d = &self.live.device;
        d.last.set(None);
        if !self.online.get() {
            d.pending.set(None);
            return;
        }
        if d.foreground.get().is_some() {
            self.report_presence(false)
        }
    }
    fn report_presence(&self, heartbeat: bool) {
        let d = &self.live.device;
        let Some(platform) = d.platform.get() else {
            return;
        };
        if !self.online.get() || !self.ready.get() {
            return;
        }
        let active = self.foreground() && self.live.connected.get();
        if active && !d.heartbeat.replace(true) {
            let c = self.clone();
            self.spawn(async move {
                loop {
                    if c.io("delay", json!(15000)).await.is_err()
                        || !c.foreground()
                        || !c.live.connected.get()
                        || !c.online.get()
                    {
                        break;
                    }
                    c.report_presence(true);
                }
                c.live.device.heartbeat.set(false);
            });
        }
        if !heartbeat && !d.running.get() && d.last.get() == Some(active) {
            return;
        }
        d.pending.set(Some(active));
        if d.running.replace(true) {
            return;
        }
        let c = self.at(LOW);
        self.spawn(async move {
            let state = &c.live.device;
            // 同一会话只允许一个上报在途。等待期间的新值覆盖旧值，不积压心跳。
            while let Some(value) = state.pending.take() {
                if !c.online.get() || !c.ready.get() {
                    break;
                }
                let result = c
                    .http(
                        "PUT",
                        "/push/presence",
                        json!({"platform":platform,"foreground":value}),
                        LOW,
                    )
                    .await;
                match result {
                    Ok(_) => {
                        state.last.set(Some(value));
                        if state.pending.get() == Some(value) {
                            state.pending.set(None);
                        }
                        c.emit(
                            "device.reported",
                            json!({"platform":platform,"foreground":value}),
                        );
                    }
                    Err(code) => {
                        state.last.set(None);
                        c.emit("device.failed", json!({"code":code}));
                    }
                }
            }
            state.running.set(false);
            for waiter in state.drained.take() {
                let _ = waiter.send(());
            }
        });
    }
    pub(crate) fn set_foreground(&self, active: bool) {
        let d = &self.live.device;
        d.changes.set(d.changes.get() + 1);
        if !active {
            self.stop_typing(None);
        }
        let previous = d.foreground.replace(Some(active));
        if active && previous == Some(false) {
            let c = self.clone();
            self.spawn(async move {
                if let Err(code) = c.at(LOW).reconcile_loaded_ui_availability(LOW).await {
                    c.emit("sync.failed", json!({"code":code}));
                }
            });
        }
        if previous == Some(active) && (d.running.get() || d.last.get() == Some(active)) {
            return;
        }
        if !active || self.live.connected.get() {
            self.report_presence(false)
        }
    }
    pub(crate) async fn release_presence(&self) {
        let d = &self.live.device;
        if d.foreground.get().is_none() {
            return;
        }
        self.set_foreground(false);
        if !d.running.get() {
            return;
        }
        let (tx, rx) = oneshot::channel();
        d.drained.borrow_mut().push(tx);
        // 关闭和切换不能无限等待网络。未送达的租约由服务端过期。
        if let Either::Right(_) = select(rx, Box::pin(self.io("delay", json!(1500)))).await {
            d.drained.borrow_mut().retain(|w| !w.is_canceled());
        }
    }
    pub(crate) async fn native_lifecycle(&self, active: bool) {
        if active {
            if !self.online.get() {
                self.set_online(true)
            }
            self.set_foreground(true);
        } else {
            let change = self.live.device.changes.get() + 1;
            if self.live.device.foreground.get().is_none() {
                self.set_foreground(false)
            } else {
                self.release_presence().await;
            }
            if change == self.live.device.changes.get() {
                self.set_online(false)
            }
        }
    }
}
