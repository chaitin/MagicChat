//! 表情目录和图片属于当前账号，消息收发不等待目录或文件同步。
use super::*;
use protocol::sticker_id;
use store::sql;

mod cache;
mod catalog;
mod repository;

// 宿主传输接口必须提供 limit。表情只在服务端上传时限大小，客户端传协议可表示的最大值。
const NO_SIZE_LIMIT: i64 = protocol::MAX_SAFE_INTEGER;

#[derive(Default)]
pub(crate) struct Stickers {
    edits: Mutex<()>,
    refresh: Flights,
    details: Flights,
    images: cache::Images,
}

// 取消桥接调用只取消等待，不中止共享任务。完成后不保留 Promise 或结果副本。
#[derive(Default)]
struct Flights(RefCell<HashMap<String, Vec<oneshot::Sender<Result>>>>);
impl Flights {
    async fn run(&self, key: &str, work: impl std::future::Future<Output = Result>) -> Result {
        let waiting = {
            let mut jobs = self.0.borrow_mut();
            if let Some(waiters) = jobs.get_mut(key) {
                let (tx, rx) = oneshot::channel();
                waiters.push(tx);
                Some(rx)
            } else {
                jobs.insert(key.to_owned(), vec![]);
                None
            }
        };
        if let Some(rx) = waiting {
            return rx.await.map_err(|_| "closed".to_owned())?;
        }
        let result = work.await;
        for waiter in self.0.borrow_mut().remove(key).unwrap_or_default() {
            let _ = waiter.send(result.clone());
        }
        result
    }
}

impl Client {
    pub(crate) async fn stickers(&self, op: &str, args: &Value) -> Result {
        match op {
            "stickers.list" => self.sticker_list().await,
            "stickers.refresh" => {
                self.stickers
                    .refresh
                    .run("catalog", self.refresh_stickers())
                    .await
            }
            "stickers.upload" => self.upload_sticker(args).await,
            "stickers.usage" => self.sticker_usage().await,
            "stickers.clear" => self.clear_stickers().await,
            _ => {
                let key = sticker_id(&args["id"])?;
                match op {
                    "stickers.get" => self.sticker_detail(&key).await,
                    "stickers.add" | "stickers.remove" => {
                        self.edit_sticker(&key, op == "stickers.add").await
                    }
                    "stickers.image" => self.sticker_image(&key, args).await,
                    "stickers.release" => {
                        self.release_sticker(&key, seq(&args["lease"])?, args["invalid"] == true)
                            .await
                    }
                    _ => Err("unknown_method".into()),
                }
            }
        }
    }
}
