use super::*;
use std::collections::{hash_map::Entry, VecDeque};

#[derive(Default)]
pub(crate) struct Outbox {
    waiting: RefCell<HashMap<String, VecDeque<oneshot::Sender<()>>>>,
    pub(super) sending: RefCell<HashMap<String, bool>>,
    pub(crate) awaiting_ack: RefCell<HashMap<i64, oneshot::Sender<()>>>,
}

// 单个会话内按调用顺序暂存、受理。失败或提前返回也必须让下一条继续。
pub(super) struct Admission<'a> {
    outbox: &'a Outbox,
    cid: &'a str,
}
impl Outbox {
    pub(super) async fn admit<'a>(&'a self, cid: &'a str) -> Result<Admission<'a>> {
        let wait = match self.waiting.borrow_mut().entry(cid.to_owned()) {
            Entry::Vacant(entry) => {
                entry.insert(VecDeque::new());
                None
            }
            Entry::Occupied(mut entry) => {
                let (tx, rx) = oneshot::channel();
                entry.get_mut().push_back(tx);
                Some(rx)
            }
        };
        if let Some(rx) = wait {
            rx.await.map_err(|_| "closed")?;
        }
        Ok(Admission { outbox: self, cid })
    }
}
impl Drop for Admission<'_> {
    fn drop(&mut self) {
        let mut queues = self.outbox.waiting.borrow_mut();
        if let Some(queue) = queues.get_mut(self.cid) {
            while let Some(next) = queue.pop_front() {
                if next.send(()).is_ok() {
                    return;
                }
            }
            queues.remove(self.cid);
        }
    }
}
