//! 同一账号的句柄共享唯一状态。切换请求优先级不复制数据库或业务副本。
use super::*;
use futures::{executor::LocalSpawner, task::LocalSpawnExt};
use std::ops::Deref;
use std::rc::Rc;

#[derive(Clone)]
pub(crate) struct Client {
    shared: Rc<State>,
    pub(crate) priority: usize,
    // 只跟踪本命令的执行证据，不能让并发命令或后台任务修改它。
    pub(crate) execution: Cell<runtime::Execution>,
}
impl Deref for Client {
    type Target = State;
    fn deref(&self) -> &State {
        &self.shared
    }
}

pub(crate) struct State {
    spawner: LocalSpawner,
    pub(crate) output: RefCell<Vec<Value>>,
    pub(crate) pending: RefCell<HashMap<u64, oneshot::Sender<Result>>>,
    pub(crate) next_id: Cell<u64>,
    pub(crate) now: Cell<i64>,
    pub(crate) last_draft_revision: Cell<i64>,
    pub(crate) account: RefCell<String>,
    pub(crate) ready: Cell<bool>,
    pub(crate) migration: Cell<bool>,
    pub(crate) online: Cell<bool>,
    pub(crate) active: RefCell<HashSet<u64>>,
    pub(crate) queue: RefCell<scheduler::Queue>,
    db_lock: scheduler::Gate,
    pub(crate) db_io: scheduler::Gate,
    pub(crate) outbox: messages::Outbox,
    pub(crate) profiles: RefCell<contacts::Profiles>,
    pub(crate) profile_edits: Mutex<()>,
    pub(crate) app_edits: Mutex<()>,
    pub(crate) avatars: contacts::Avatars,
    pub(crate) stickers: stickers::Stickers,
    pub(crate) directory: contacts::DirectorySync,
    pub(crate) files: attachments::Attachments,
    pub(crate) conversations: RefCell<conversations::Conversations>,
    pub(crate) window: RefCell<Option<(String, i64, Value)>>,
    pub(crate) sync_lock: Mutex<()>,
    pub(crate) live: realtime::Live,
    pub(crate) flushing_reads: Cell<bool>,
    pub(crate) integrations: integrations::Integrations,
}

impl Client {
    pub(crate) fn new(spawner: LocalSpawner) -> Self {
        Self {
            shared: Rc::new(State {
                profiles: RefCell::default(),
                profile_edits: Mutex::new(()),
                app_edits: Mutex::new(()),
                avatars: Default::default(),
                stickers: Default::default(),
                directory: Default::default(),
                files: Default::default(),
                conversations: RefCell::default(),
                sync_lock: Mutex::new(()),
                window: RefCell::default(),
                live: Default::default(),
                outbox: Default::default(),
                flushing_reads: Cell::new(false),
                integrations: Default::default(),
                spawner,
                output: RefCell::default(),
                pending: RefCell::default(),
                next_id: Cell::new(0),
                now: Cell::new(0),
                last_draft_revision: Cell::new(0),
                account: RefCell::default(),
                ready: Cell::new(false),
                migration: Cell::new(false),
                online: Cell::new(false),
                active: RefCell::default(),
                queue: RefCell::default(),
                db_lock: Default::default(),
                db_io: Default::default(),
            }),
            priority: NORMAL,
            execution: Cell::default(),
        }
    }
    pub(crate) fn at(&self, p: usize) -> Self {
        Self {
            shared: self.shared.clone(),
            priority: p,
            execution: Cell::default(),
        }
    }
    pub(crate) async fn writer(&self) -> scheduler::Permit<'_> {
        self.db_lock.acquire(self.priority).await
    }
    pub(crate) fn spawn(&self, f: impl std::future::Future<Output = ()> + 'static) {
        // 委托给另一个任务后，当前命令看不到它实际发出的 I/O（例如输入状态的 WS 帧）。
        // 此后即使等待超时也不能声称尚未执行。新命令由 at() 建立独立的证据。
        self.execution.set(runtime::Execution::Uncertain);
        self.spawner.spawn_local(f).expect("内核运行中");
    }
    pub(crate) fn emit(&self, name: &str, data: Value) {
        self.output
            .borrow_mut()
            .push(json!({"t":"event","name":name,"data":data}));
    }

    pub(crate) async fn start(&self, a: &Value, migration: bool) -> Result {
        if !self.account.borrow().is_empty() {
            return Err("already_started".into());
        }
        *self.account.borrow_mut() = id(a, "userId")?;
        *self.integrations.target.borrow_mut() = a.clone();
        self.integrations.foreground.set(true);
        self.migration.set(migration);
        if migration && a["online"] == true {
            self.account_profile("account.verify", &Value::Null, HIGH)
                .await?;
        }
        self.init_db().await?;
        self.restore().await?;
        self.configure_files(&a["attachments"]);
        self.restore_profiles().await?;
        self.restore_directory().await?;
        if !migration {
            self.restore_avatars().await?;
        }
        self.ready.set(true);
        if migration {
            // 只允许显式校准，不能进入恢复待发、已读和实时连接的联网周期。
            self.online.set(a["online"] == true);
        } else {
            self.set_online(a["online"] != false);
        }
        Ok(json!({"userId":*self.account.borrow()}))
    }
    pub(crate) async fn logout(&self) -> Result {
        self.release_presence().await;
        let r = self.http("POST", "/auth/logout", Value::Null, HIGH).await;
        self.set_online(false);
        self.ready.set(false);
        // 断网时仍要清理本机凭据，不能把本地清除当作远端撤销成功。
        if r.is_err() {
            self.io("forget_session", Value::Null).await?;
        }
        r
    }
}
