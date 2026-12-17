use super::*;
use std::collections::VecDeque;

// 不占用数据库连接等待 HTTP 调度。给交互操作留出至少两个槽位。
#[derive(Default)]
pub(crate) struct Queue {
    waiting: [VecDeque<oneshot::Sender<()>>; 3],
    running: usize,
    background: usize,
    slot: usize,
    cap: usize,
}
impl Queue {
    pub(crate) fn limit(&mut self, n: u64) {
        self.cap = n.clamp(1, 8) as usize;
    }
    pub fn enter(&mut self, p: usize) -> Result<oneshot::Receiver<()>> {
        if self.waiting.iter().map(VecDeque::len).sum::<usize>() >= 512 {
            return Err("busy".into());
        }
        let (tx, rx) = oneshot::channel();
        self.waiting[p].push_back(tx);
        self.pump();
        Ok(rx)
    }
    pub fn leave(&mut self, p: usize) {
        self.running -= 1;
        if p == LOW {
            self.background -= 1;
        }
        self.pump();
    }
    fn pump(&mut self) {
        const ORDER: [usize; 7] = [HIGH, HIGH, NORMAL, HIGH, NORMAL, HIGH, LOW];
        let capacity = if self.cap == 0 { 4 } else { self.cap };
        while self.running < capacity {
            let mut issued = false;
            for _ in 0..ORDER.len() {
                let p = ORDER[self.slot];
                self.slot = (self.slot + 1) % ORDER.len();
                if p == LOW && self.background >= 2 {
                    continue;
                }
                if let Some(tx) = self.waiting[p].pop_front() {
                    if tx.send(()).is_ok() {
                        self.running += 1;
                        if p == LOW {
                            self.background += 1;
                        }
                        issued = true;
                        break;
                    }
                }
            }
            if !issued {
                break;
            }
        }
    }
}

// 业务写入串行化和单连接 I/O 各自排队。交接只发生在整个操作完成之后。
#[derive(Default)]
pub(crate) struct Gate {
    held: Cell<bool>,
    waiting: RefCell<[VecDeque<oneshot::Sender<()>>; 3]>,
    turns: Cell<usize>,
}
pub(crate) struct Permit<'a>(&'a Gate);
impl Gate {
    pub(crate) async fn acquire(&self, p: usize) -> Permit<'_> {
        if self.held.replace(true) {
            let (tx, rx) = oneshot::channel();
            self.waiting.borrow_mut()[p].push_back(tx);
            rx.await.expect("等待者只由当前执行器唤醒");
        }
        Permit(self)
    }
}
impl Drop for Permit<'_> {
    fn drop(&mut self) {
        let gate = self.0;
        let n = gate.turns.get();
        let order = match n % 8 {
            7 => [LOW, HIGH, NORMAL],
            3 => [NORMAL, HIGH, LOW],
            _ => [HIGH, NORMAL, LOW],
        };
        let mut queues = gate.waiting.borrow_mut();
        for p in order {
            while let Some(next) = queues[p].pop_front() {
                if next.send(()).is_ok() {
                    gate.turns.set(n.wrapping_add(1));
                    return;
                }
            }
        }
        gate.held.set(false);
        gate.turns.set(0);
    }
}

#[test]
fn database_priority_does_not_preempt_or_starve() {
    use futures::{executor::LocalPool, task::LocalSpawnExt};
    use std::rc::Rc;
    let mut pool = LocalPool::new();
    let gate = Rc::new(Gate::default());
    let held = pool.run_until(gate.acquire(LOW));
    let log = Rc::new(RefCell::new(Vec::new()));
    for p in [LOW, NORMAL].into_iter().chain([HIGH; 10]) {
        let gate = gate.clone();
        let log = log.clone();
        pool.spawner()
            .spawn_local(async move {
                let _g = gate.acquire(p).await;
                log.borrow_mut().push(p)
            })
            .unwrap();
    }
    pool.run_until_stalled();
    assert!(log.borrow().is_empty());
    drop(held);
    pool.run();
    let seen = log.borrow();
    assert_eq!(seen.len(), 12);
    assert_eq!(seen[0], HIGH);
    assert_eq!(seen[3], NORMAL);
    assert_eq!(seen[7], LOW);
}

#[test]
fn background_leaves_room() {
    let mut q = Queue::default();
    let _one = q.enter(LOW).unwrap();
    let _two = q.enter(LOW).unwrap();
    let mut three = q.enter(LOW).unwrap();
    assert!(three.try_recv().unwrap().is_none());
    let mut high = q.enter(HIGH).unwrap();
    assert!(high.try_recv().unwrap().is_some());
    q.leave(HIGH);
    q.leave(LOW);
    assert!(three.try_recv().unwrap().is_some());
}
