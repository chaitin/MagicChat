//! 按实体去重、合并等待者和处理条件请求升级；网络与落盘在 resolve 中完成。
use super::*;
impl Client {
    // false 只表示在途权限变化。资料版本落后等错误不能冒充无权访问。
    pub(crate) async fn load_profile(
        &self,
        kind: &'static str,
        id: Id,
        p: usize,
        options: LoadOptions,
    ) -> Result<bool> {
        let LoadOptions {
            refresh,
            full,
            basic,
            presence_request,
        } = options;
        let key = (kind, id);
        let (schedule, rx) = {
            let mut store = self.profiles.borrow_mut();
            let refresh = refresh || (self.online.get() && store.recheck.contains(&key));
            if !refresh
                && !full
                && store.cache.get(&key).is_some_and(|v| {
                    basic || (!v.basic && (!self.online.get() || !v.needs_details()))
                })
            {
                return Ok(true);
            }
            if store.jobs.len() >= 10000 && !store.jobs.contains_key(&key) {
                return Err("busy".into());
            }
            let job = store.jobs.entry(key).or_insert_with(|| Load {
                priority: p,
                ..Default::default()
            });
            job.priority = job.priority.min(p);
            let required = if full {
                Freshness::Full
            } else if refresh {
                Freshness::Conditional
            } else {
                Freshness::Cached
            };
            job.required = job.required.max(required);
            job.needs_members |= kind == "groups" && !basic;
            let (tx, rx) = oneshot::channel();
            job.waiters.push((presence_request, tx));
            (!job.running && store.timers.insert((kind, p)), rx)
        };
        if schedule {
            let c = self.clone();
            self.spawn(async move {
                c.drain_profiles(kind, p).await;
            });
        }
        rx.await.map_err(|_| "closed".to_owned())?
    }

    async fn drain_profiles(&self, kind: &'static str, p: usize) {
        let _ = self.io("delay", json!([0, 5, 30][p])).await;
        let ids = {
            let mut store = self.profiles.borrow_mut();
            store.timers.remove(&(kind, p));
            let mut ids = Vec::new();
            for ((k, id), job) in &mut store.jobs {
                if *k == kind && !job.running && job.priority == p {
                    job.running = true;
                    ids.push(*id);
                }
            }
            ids
        };
        for group in ids.chunks(limit(kind)) {
            self.resolve_waiters(kind, p, group).await;
        }
    }

    async fn resolve_waiters(&self, kind: &'static str, p: usize, group: &[Id]) {
        // 条件请求发出后升级为 full 时，只补查未满足的 ID。
        let mut todo = group.to_vec();
        while !todo.is_empty() {
            // 只剩在线订阅的任务，在合批期间可能已退订或收到实时值。不能因此取消普通资料查询。
            let epoch = {
                let mut state = self.profiles.borrow_mut();
                let active = self.active.borrow();
                todo.retain(|&id| {
                    let key = (kind, id);
                    let known = state.presence.contains_key(&key);
                    let job = state.jobs.get_mut(&key).unwrap();
                    if job
                        .waiters
                        .iter()
                        .any(|(req, _)| req.is_none_or(|r| !known && active.contains(&r)))
                    {
                        // 重连时只保留当前周期已收到的推送；派发后若再次断线，reset_presence 会重新阻断。
                        job.newer_presence &= known;
                        return true;
                    }
                    for (_, tx) in state.jobs.remove(&key).unwrap().waiters {
                        let _ = tx.send(Ok(false));
                    }
                    false
                });
                state.validation_epoch
            };
            if todo.is_empty() {
                break;
            }
            let result = self.at(p).resolve_batch(kind, &todo, p, epoch).await;
            let mut state = self.profiles.borrow_mut();
            // 重连期间后来加入的等待者不能共享旧连接的确认结果。
            if epoch != state.validation_epoch && self.ready.get() && self.online.get() {
                continue;
            }
            for id in std::mem::take(&mut todo) {
                let key = (kind, id);
                if result.is_ok()
                    && state.jobs.get(&key).is_some_and(|job| {
                        !job.invalidated
                            && !job.superseded
                            && (job.served < job.required || (job.basic_sent && job.needs_members))
                    })
                {
                    todo.push(id);
                    continue;
                }
                let Some(job) = state.jobs.remove(&key) else {
                    continue;
                };
                let res = match &result {
                    Err(code) => Err(code.clone()),
                    Ok(_) if job.invalidated => Ok(false),
                    Ok(_) if job.superseded => Err("stale_profile".into()),
                    Ok(_) => Ok(true),
                };
                for (_, waiter) in job.waiters {
                    let _ = waiter.send(res.clone());
                }
            }
        }
    }
}
