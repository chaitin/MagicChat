#![cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
mod integrations;
mod protocol;
mod time;
mod wasm;
use futures::{channel::oneshot, executor::LocalSpawner, lock::Mutex, task::LocalSpawnExt};
use protocol::{array, id, seq, text, uuid};
use serde_json::{json, Value};
use std::{
    cell::{Cell, RefCell},
    collections::{HashMap, HashSet},
    ops::Deref,
    rc::Rc,
};
type Result<T = Value> = std::result::Result<T, String>;
#[derive(Clone)]
struct Client {
    state: Rc<State>,
    cleanup: bool,
}
struct State {
    integrations: integrations::Integrations,
    account: RefCell<String>,
    ready: Cell<bool>,
    online: Cell<bool>,
    now: Cell<i64>,
    spawner: LocalSpawner,
    output: RefCell<Vec<Value>>,
    pending: RefCell<HashMap<u64, oneshot::Sender<Result>>>,
    next_id: Cell<u64>,
    active: RefCell<HashSet<u64>>,
}
impl Deref for Client {
    type Target = State;
    fn deref(&self) -> &State {
        &self.state
    }
}
pub(crate) fn validate_numbers(v: &Value) -> Result<()> {
    match v {
        Value::Number(n) if n.is_i64() || n.is_u64() => {
            if n.as_i64()
                .is_none_or(|v| v.unsigned_abs() > 9_007_199_254_740_991)
            {
                return Err("unsafe_integer".into());
            }
        }
        Value::Array(list) => {
            for item in list {
                validate_numbers(item)?
            }
        }
        Value::Object(map) => {
            for item in map.values() {
                validate_numbers(item)?
            }
        }
        _ => {}
    }
    Ok(())
}
impl Client {
    fn new(spawner: LocalSpawner) -> Self {
        Self {
            cleanup: false,
            state: Rc::new(State {
                integrations: Default::default(),
                account: RefCell::default(),
                ready: Cell::new(false),
                online: Cell::new(false),
                now: Cell::new(0),
                spawner,
                output: RefCell::default(),
                pending: RefCell::default(),
                next_id: Cell::new(0),
                active: RefCell::default(),
            }),
        }
    }
    fn spawn(&self, work: impl std::future::Future<Output = ()> + 'static) {
        self.spawner
            .spawn_local(work)
            .expect("application executor")
    }
    fn emit(&self, name: &str, data: Value) {
        self.output
            .borrow_mut()
            .push(json!({"t":"event","name":name,"data":data}));
    }
    async fn io(&self, op: &str, args: Value) -> Result {
        if !self.ready.get() && !self.cleanup {
            return Err("closed".into());
        }
        let key = self.next_id.get() + 1;
        self.next_id.set(key);
        let (tx, rx) = oneshot::channel();
        self.pending.borrow_mut().insert(key, tx);
        let mut frame = json!({"t":"io","id":key,"op":op,"args":args});
        if self.cleanup {
            frame["cleanup"] = json!(true);
        }
        self.output.borrow_mut().push(frame);
        let result = rx.await.map_err(|_| "closed".to_owned())??;
        if !self.ready.get() && !self.cleanup {
            return Err("closed".into());
        }
        validate_numbers(&result)?;
        Ok(result)
    }
    fn accept(&self, mut input: Value) {
        self.now
            .set(input["now"].as_i64().unwrap_or(self.now.get()));
        let key = input["id"].as_u64().unwrap_or(0);
        match input["t"].as_str() {
            Some("done") => {
                if let Some(tx) = self.pending.borrow_mut().remove(&key) {
                    let _ = tx.send(match input["error"].as_str() {
                        Some(e) => Err(e.to_owned()),
                        None => Ok(input["value"].take()),
                    });
                }
            }
            Some("cancel") => {
                self.active.borrow_mut().remove(&key);
            }
            Some("meeting_media") => {
                let c = self.clone();
                self.spawn(async move {
                    let _ = c.call_media_event(&input["value"]).await;
                });
            }
            Some("call") => {
                let closing = input["op"] == "integrations.close";
                if !closing && self.active.borrow().len() >= 2048 {
                    self.output
                        .borrow_mut()
                        .push(json!({"t":"reply","id":key,"error":"busy"}));
                    return;
                }
                if closing {
                    self.active.borrow_mut().clear();
                }
                self.active.borrow_mut().insert(key);
                let c = self.clone();
                self.spawn(async move {
                    let op = input["op"].as_str().unwrap_or("");
                    let result = if op == "integrations.start" {
                        c.start_integrations(&input["args"])
                    } else if !c.ready.get() {
                        Err("not_started".into())
                    } else {
                        c.integration_call(op, &input["args"]).await
                    };
                    if c.active.borrow_mut().remove(&key) {
                        c.output.borrow_mut().push(match result {
                            Ok(value) => json!({"t":"reply","id":key,"value":value}),
                            Err(error) => json!({"t":"reply","id":key,"error":error}),
                        });
                    }
                });
            }
            _ => {}
        }
    }
}
