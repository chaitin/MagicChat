# Zulip 与本项目：服务端消息架构源码对照报告

**评审结论：先统一消息写入规则，再隔离投递的执行成本；现有证据不支持先重做消息分区或移除全局锁。**

本报告回答三个问题：一条消息的正确性由哪些数据库约束和代码共同保证？事务提交与通知送达之间有什么边界？哪些优化会破坏已经存在的顺序或权限保证？对象是服务端，不评估客户端界面。

| 源码基线 | 本地位置 | 提交 |
|---|---|---|
| Zulip 官方主仓 | `tmp/zulip/` | `5c6cea493d0d39c0b553e6926fd58e25c00ccce0` |
| 本项目 | `server/` | `77a908fcceb6ad16b62893a4e4b1be32a6e72185` |

**证据口径。** 下文的“实现”可按路径和行号在上述版本复核；“风险”是由调用顺序推出的可能后果，不是生产故障。实际运行了本项目 4 个现有定向测试，结果见第六节。没有运行 Zulip、启动 PostgreSQL 或采集生产查询计划；没有用 SQLite 测试时间替代性能数据。

## 一、两套服务端解决的不是同一个数据模型

| 决策 | Zulip 的实现 | 本项目的实现 | 取舍 |
|---|---|---|---|
| 什么是一条消息 | `Message` 保存受众、正文、主题等共享事实；`Recipient` 表示频道或私聊参与者集合。 | 正文按 UTC 年、再按会话哈希分区；`message_registry` 跨分区保存消息身份、会话序号、幂等键和定位信息。 | 一个强调受众与个人消息关系，一个强调会话内顺序及分区定位。不能用表的数量判断优劣。 |
| 什么是个人状态 | `UserMessage` 的用户和消息组合唯一，记录已读、提及等标记；发送时批量构造，部分长期不活跃用户有例外。 | 普通会话成员和话题参与者维护相应进度；普通用户发送时推进自己的已读位置，并处理提及、选项进度。 | 逐消息标记能表达不连续的已读集合，但增加大频道写入量；连续游标成本低，但表达不了任意洞。不应只为对齐 Zulip 换模型。 |
| 话题是什么 | 频道消息上的主题字段；用户的关注、静音等策略单独存储。 | 话题是有自己 ID 的会话，并关联父会话及源消息；访问上下文同时保留目标与成员资格所属会话。 | 本项目确实需要校验父会话成员资格与源消息可见性。删掉父子关系不叫优化，而是改变产品语义。 |
| 谁能看历史 | 历史查询先判断能否包含订阅前记录，然后选基础查询并叠加过滤条件；不是所有合法读取都必须命中一条个人收件记录。 | 回复、历史和话题路径需要考虑成员可见起始序号；用户发送带引用的消息时，还会按收件人构造可见的引用摘要。 | 两边都不能把“已识别这个用户”简单等同于“可看这条消息及其引用”。 |

**源码定位：** Zulip：`tmp/zulip/zerver/models/recipients.py:15`、`tmp/zulip/zerver/models/messages.py:76`、`tmp/zulip/zerver/models/messages.py:520`、`tmp/zulip/zerver/models/user_topics.py:14`、`tmp/zulip/zerver/lib/narrow.py:1463`。本项目：`server/migrations/00015_partition_messages_by_year_and_conversation.sql:2`、`server/internal/application/conversationaccess/context.go:23`、`server/internal/application/message/create.go:226`、`server/internal/application/message/history.go:404`。

## 二、Zulip：一次发送在哪里提交，在哪里开始投递

**① 业务入口与写入。** Django 的 `send_message_backend` 解析受众、正文等参数并调用 `check_send_message`。核心写入 `do_send_messages` 带事务：批量写 Message、认领附件、按接收人生成 flags、批量写 UserMessage。这是普通消息发送的关键路径，并非声称整个项目的每一种业务修改都只经过一个函数。见 `tmp/zulip/zerver/views/message_send.py:132`、`tmp/zulip/zerver/actions/message_send.py:1192`、`tmp/zulip/zerver/actions/message_send.py:1284`。

**② 在业务侧计算受众，不让实时进程逐人重做业务查询。** 发送代码构造共享的消息载荷和一组按用户区分的标记、提及和通知条件，再调用 `send_event_on_commit`。Tornado 按订阅和用户信息生成实际投递载荷。这不是“发消息 O(1)”：Django 仍要处理与收件人数相关的数据；收益在于避免把主要数据库访问搬到长连接进程里。见 `tmp/zulip/zerver/actions/message_send.py:1408`、`tmp/zulip/zerver/actions/message_send.py:1452`、`tmp/zulip/zerver/actions/message_send.py:1540`、`tmp/zulip/zerver/tornado/event_queue.py:1315`。

**③ 事务成功才发布，不等于数据库与队列原子提交。** 发布代码注册 Django 的 `transaction.on_commit` 回调，回调按目标 Tornado 分片向队列发布；启用 RabbitMQ 时，执行实际的 `json_publish`。因此，回滚不会触发这条提交回调；但这里不是把消息行与 RabbitMQ 消息一起写入同一数据库事务。也不能说 HTTP 路径完全不承担发布成本：请求不必亲自完成所有连接扇出，不代表提交回调没有执行成本。见 `tmp/zulip/zerver/tornado/django_api.py:241`、`tmp/zulip/zerver/tornado/django_api.py:273`、`tmp/zulip/zerver/lib/queue.py:469`。

**④ 工作进程解决的是另一种等待。** 在线事件由 Tornado 处理；邮件、设备推送、链接预览等可以交给各自的工作队列。以通知为例，在排队与真正发送之间用户可能已经读过消息；最终发送前需要再次判断，而不是机械执行最初的决定。实时进程可以按组织分配到端口集合，再按用户 ID 选端口；这是连接与事件队列的路由，不是消息表分库。见 `tmp/zulip/zerver/tornado/sharding.py:25`、`tmp/zulip/zerver/worker/missedmessage_mobile_notifications.py:48`、`tmp/zulip/docs/subsystems/notifications.md:103`。

**⑤ 启动同步是服务端契约。** 对已认证注册，服务端先分配订阅队列，再读初始状态，再把读取期间累积的事件应用到它，返回结果和该队列的位置。后续请求按已确认位置裁剪事件；队列失效要重新注册。这条临时队列不是 RabbitMQ 的同义词，也不是永久的全局业务日志。测试把“旧状态应用事件”和“操作后重新查询”放在一起比较。见 `tmp/zulip/zerver/lib/events.py:2195`、`tmp/zulip/zerver/lib/events.py:2243`、`tmp/zulip/zerver/tornado/event_queue.py:820`、`tmp/zulip/zerver/tests/test_events.py:466`。

## 三、本项目：一条用户新消息跨过了哪些边界

以下是普通用户新建成功且启用正常 Server 装配的路径，不把应用发送、幂等重试、系统消息或设备推送一概而论。

| 阶段 | 源码中实际发生的事 | 边界 |
|---|---|---|
| 1. 取得写入资格 | 开启事务，按会话类型加载并加锁；检查能否发送、幂等记录和引用。话题路径按父会话、目标会话和话题记录取锁。 | 会话内序号不是随意读取后加一，它依赖调用方事务、锁和唯一约束。 |
| 2. 写事实和摘要 | 分配下一条 seq，插入消息，更新会话的最后消息 ID、序号、摘要与时间，推进个人进度、计算收件人。PostgreSQL 的插入触发器维护注册表。 | 正文、注册表和这些事务内变化同成同败。最后摘要是派生值，但当前设计要求一起提交。 |
| 3. 为应用记录待投递责任 | 在事务末尾取注入的 `appEventMu`，随后计算适用应用并写 outbox；没有目标应用时可不产生 outbox 行。正常装配下，锁是在确定最终 outbox 为空之前取得的。 | 应用事件行与消息可原子落盘。不是所有普通用户设备都有一行对应事件。 |
| 4. 提交后投递 | 用户新消息按收件人组装视图、通知在线连接，再经过提交后钩子和应用投递，最后为响应构造发送者视图。前述互斥锁由外层 defer 释放。 | 数据库事务已结束，但进程互斥锁仍在。应用写入可靠性、普通连接入队、对端处理成功是不同阶段。 |

定位：`server/internal/application/message/create.go:125`、`server/internal/application/message/create.go:181`、`server/internal/application/message/create.go:247`、`server/internal/application/message/outbox.go:124`、`server/internal/httpserver/server.go:262`、`server/internal/httpserver/message_application_adapters.go:13`。

### 应用重连为什么也要占同一把锁

应用完成最初鉴权和升级后，服务端加锁、注册连接、再次验证凭据、启动连接处理，并重放 outbox，重放返回后才解锁。重新验证的注释说明：禁用、删除或轮换密钥的并发操作必须能发现这条新连接；不能为了缩短临界区随便交换注册和鉴权顺序。

重放先读该应用的已确认游标，再按 `app_id` 和 `id > cursor` 升序，每页 100 条入队。一页有上限，**整次持锁重放不是只处理 100 条**。实时和重放都经过载荷策略处理。应用确认时，服务端验证该游标属于当前应用，只向前推进确认点，并删除该应用已确认的 outbox 前缀。可见其用途是“待消费记录”，不是永久审计日志；在确认前断开，记录有机会再次重放，不能宣称业务效果恰好一次。

定位：`server/internal/httpserver/app_websocket_handlers.go:62`、`server/internal/httpserver/app_message_events.go:50`、`server/internal/httpserver/app_message_events.go:87`、`server/internal/httpserver/app_request_handlers.go:602`。普通用户在线消息则由 `server/internal/httpserver/message_handlers.go:591` 构造普通事件，`server/internal/realtime/pool.go:293` 在入队失败时关闭连接。这两种投递语义不应混写成一个“消息已送达”。

## 四、真正影响后续优化的三个设计点

### 1. 写规则分散：这是已确认的维护问题，不需要压测才能看见

用户发送、应用发送、系统消息和任务提醒分别实现了“按会话递增 seq → 写正文 → 更新最后消息字段”。如果只改普通发送，任务提醒仍可走另一份实现。相反，权限、幂等键来源和通知对象在这些路径中确实不同，不应硬塞进一个万能发送方法。

**建议：** 提取能加入调用方事务的“追加消息”原语，只维护序号、正文和最后消息字段；明确由谁取得会话锁，以及已有事务怎样传入。群成员变更和伴随的系统消息仍可一起回滚。先做行为等价迁移，不改表。例证：`server/internal/application/message/create.go:210`、`server/internal/application/message/app_create.go:115`、`server/internal/application/conversation/system_message.go:247`、`server/internal/application/message/task_reminder_notification.go:42`。

### 2. 慢重放可能拖长无关发送：代码能证明竞争关系，不能证明生产瓶颈

同一 Server 内，不同会话的用户新消息可能竞争同一个进程级互斥锁。排队发生在事务末尾，等待者此时已经持有自己的数据库锁；持锁者则可能在提交后做逐人投递，或是一条正在重放多个分页的应用连接。另一类竞争来自同一父会话下的话题：它们可能本来就会竞争父行。两者需要分开测。

**建议：** 先分别测“数据库行锁等待”“appEventMu 等待及持有”“commit 到返回”“每次重放页数”。只有后者确实构成热点时，才设计按应用隔离的重放/实时交接，或者独立投递执行器。新方案必须保留同一应用的游标顺序、重新鉴权、失败重试和去重语义。若一次消息对应多个应用，还需定义跨应用取锁顺序，不能只把一把 Mutex 换成一张 map。进程锁也不能作为跨实例顺序保证；本报告未验证多实例部署行为。

### 3. 冗余有两种：保证唯一性所必需的，与为读取速度付费的

注册表的主键、会话序号唯一约束和带条件的幂等唯一索引都有清楚用途。插入触发器建立注册行，更新触发器禁止改动身份与分区路由字段，并同步摘要、撤回和删除信息。注册表中的摘要、会话中的最后摘要、消息自身摘要不是同一类承诺，不应成批删除，也不能仅凭有副本就断定性能差。

**建议：** 给每一项重复字段列出权威来源、读者、维护点、是否可重建；再用 PostgreSQL 执行计划与写放大数据核实收益。优先验证引用消息的逐人构造：普通无引用消息可快速返回；带引用时按收件人查可见的原消息，并可能查发送者名称。只能合并公共查询，不能省略个人可见性判定。依据：`server/migrations/00015_partition_messages_by_year_and_conversation.sql:16`、`server/migrations/00015_partition_messages_by_year_and_conversation.sql:235`、`server/migrations/00015_partition_messages_by_year_and_conversation.sql:280`、`server/internal/application/message/history.go:404`。

## 五、改造顺序与验收条件

| 顺序 | 改动或实验 | 验收；何时不继续 |
|---|---|---|
| 1. 建基线 | 在隔离 PostgreSQL 环境对照同群与不同群发送、普通文本与引用、无重放与积压重放；保持机器、成员数、消息量和并发相同。 | 分别记录事务时长、行锁等待、进程锁等待/持有、SQL 次数、重放页数及请求 p50/p95/p99。拿不到分段数据，不据总延迟宣布分区或锁是根因。 |
| 2. 收拢写规则 | 在既有事务里复用追加消息的核心逻辑，逐条迁移发送入口。 | 用户、应用、系统、提醒四条路径的序号、摘要一致；原有幂等键语义不变；强制失败后不留半条消息。不要借此改变通知或历史权限。 |
| 3. 优化已测出的热点 | 若重放争锁，拆投递交接；若逐人查询占主导，批量取得共同信息并按人过滤；若主要是同一会话行等待，则先审查事务持锁时间。 | 至少覆盖确认前断连、重放中有新发送、授权变更、慢消费者、重复请求；不能用性能改善换取越权或跳过未确认事件。 |
| 4. 最后决定物理迁移 | 仅对证明成本过高的字段、索引或分区访问路径制定迁移。 | 先做可重建校验和读路径对照；定义旧新结果比对及回退。若登记表已有效支持幂等和历史定位而非热点，保留。 |

**服务端契约测试可直接借鉴 Zulip：** 对一次退群、撤回或群资料变更，用同一授权身份比较“操作前权威状态＋按该身份生成的事件”与“操作后重新读取的权威状态”。同时单独检查不能收到该变化的身份。它检验的是服务端对状态和受众的定义，而不是某个界面是否刷新。Zulip 的退订动作将本人退订、其他成员关系变化、失去可见性分开处理：`tmp/zulip/zerver/actions/streams.py:967`、`tmp/zulip/zerver/actions/streams.py:1012`。

## 六、本轮实际验证与边界

本项目 `server/internal/httpserver` 的以下四项既有测试使用 `-count=1` 单次重跑，均为 **PASS**：

| 测试 | 实际覆盖 |
|---|---|
| `TestUserMessageRollsBackWhenAppEventOutboxInsertFails` | 注入 outbox 插入失败，检查消息和 outbox 都没有留下，提交后钩子未运行。 |
| `TestUserRealtimeCallbackRunsBeforeAppDeliveryBoundary` | 测试场景中用户实时回调在应用交付边界之前；重复幂等请求不会再触发两项回调。 |
| `TestConcurrentAppMessagesPersistOutboxInSequenceOrder` | 同一应用会话并发发送的时序用例；测试显式检查提交后仍持有互斥锁。不能推出不同实例之间也有此保证。 |
| `TestAppWebSocketReplaysOutboxInBoundedPages` | 构造 205 条未确认记录，检查按游标顺序收取、查询以 100 为分页上限。它验证顺序与分页，不是慢消费者压测。 |

复核命令（在本仓库根目录执行）：

~~~sh
cd server
GOTOOLCHAIN=local GOPROXY=off GOSUMDB=off go test -count=1 -v -run '^(TestUserMessageRollsBackWhenAppEventOutboxInsertFails|TestUserRealtimeCallbackRunsBeforeAppDeliveryBoundary|TestConcurrentAppMessagesPersistOutboxInSequenceOrder|TestAppWebSocketReplaysOutboxInBoundedPages)$' ./internal/httpserver
~~~

测试路由使用内存 SQLite 和本地 HTTP 测试服务器，见 `server/internal/httpserver/server_test.go:43`。**它们没有验证 PostgreSQL 的真实锁等待、分区裁剪、RabbitMQ 故障恢复或整站吞吐量。** 本轮只交付报告，未修改两套服务端实现。

**决策建议：** 现在有证据支持统一追加消息的职责、为锁和投递加分段观测；有证据支持保留应用 outbox 的原子落盘；没有证据支持删除注册表、照搬 Zulip 的逐人收件表，或仅为模仿其进程结构而引入消息中间件。

