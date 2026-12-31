# 服务端 V2：会话同步与实时通信改造方案

> 状态：服务端工作区已实现，待 PostgreSQL 集成与容量验收。改造前基线：`4c00e0db57`。
> 范围：Go 服务端、PostgreSQL、面向普通用户的 HTTP 与 WebSocket 协议。不涉及三端 UI、SDK 内部实现或应用机器人协议改造。

**目标：即使普通消息没有增加，服务端也能告诉离线设备，已有消息发生了哪些变化。** 新增消息沿用消息序号；撤回、表情和投票使用独立的会话事件序号；资料变化复用已有实体版本；个人状态直接返回最新值。WebSocket 负责低延迟通知，HTTP 负责查证与补拉。

例如，某群最大消息序号仍为 300，但第 95 条消息被贴了表情。服务端把会话的事件序号从 51 推到 52。重连查询只需发现事件进度落后，不必重新下载 300 条消息，更不需要重发整个群的成员列表。

## 1. 改造边界

| 范围 | 本期方案 | 保留不变 |
|---|---|---|
| 数据库 | 新增 `conversations.last_event_seq` 和一张按周分区的逻辑表 `conversation_events` | 现有消息分区、`message_registry`、成员及偏好表、实体版本表 |
| HTTP | 新增 8 个 V2 接口：`sync` 下的通讯录、状态、消息、消息定位、事件，以及 `resolve` 下的用户、群组、应用资料 | 旧版 HTTP 路径和响应契约，包括 `/api/client/users/resolve`、`/api/client/entities/resolve` |
| 实时通信 | 新增 `/api/client/v2/ws`，按连接版本编码事件 | 旧版 `/api/client/ws`、鉴权、心跳及连接池；`/api/app/ws` 不变 |
| 写入路径 | 撤回、表情、投票在业务事务内追加事件，提交后通知 | 现有登录、发消息、上传、置顶、免打扰和已读接口 |
| 运维 | 事件保留当前周及前 19 周，另预建未来 2 周 | 不新增 Redis、Kafka 或独立同步服务 |

不新增 `user_events`、`conversation_event_sequences`、`min_event_seq` 或设备消费进度表。不做永久操作审计，不保证无限期离线后的旧副本全部一致。下文接口描述当前 V2 契约，容量参数待压测验证。

```mermaid
flowchart TB
    A[现有业务 HTTP 接口] --> B[应用服务：鉴权与业务校验]
    B --> T[同一 PostgreSQL 事务]
    T --> M[(消息、业务状态及版本)]
    T --> E[(会话事件与事件序号)]
    T -->|提交成功| D[实时事件分发]
    D --> V1[WS V1 编码]
    D --> V2[WS V2 编码]
    Q[V2 同步查询] --> R[授权与可见范围检查]
    R --> M
    R --> E
    P[周分区维护] --> E
```

## 2. 同步依据与数据归属

| 数据 | 权威来源 | 发现变化的依据 | 获取方式 |
|---|---|---|---|
| 新增聊天内容 | `messages`、`message_registry` | 每个会话的 `last_message_seq` | `sync/messages` |
| 旧消息撤回、表情、独立 choice 回答及源消息关联的话题创建与归档 | 原消息及对应业务表 | 目标消息所属会话的 `last_event_seq` | `sync/events`，需要时按消息序号查询最新状态 |
| UI 选择的本人答案 | 本人回答及 `message_ui_choice_versions` | 当前账号在该会话的 `my_choice_version` | `sync/state` 发现变化，选择快照接口读取本人答案 |
| 用户、群资料及群成员关系、应用 | 各自业务表 | 每个实体的 `revision`，V2 对外称 `version` | `resolve/users`、`resolve/groups`、`resolve/apps` |
| 已读、未读提醒、置顶、免打扰、隐藏 | 成员、话题参与者和个人偏好表 | 当前账号的状态快照 | `sync/state` |
| 正在输入等瞬时信号 | 当前连接上的实时动作 | 不设历史游标 | 仅 WS，遵守[现有对话状态规则](server/conversation-status.md) |

### 2.1 三个数字不能混用

- **消息序号**标识聊天记录的位置。`last_message_seq` 是会话已产生的最高位置，不表示所有历史记录今天仍然可查。
- **事件序号**标识这个会话的第几次已记录变更。事件 52 可以指向消息 95；不同会话的事件 52 互不相关。
- **资料版本**只回答资料是否变化，不表示漏了多少条消息。资料版本 10 直接更新到 15 时，读取版本 15 的最终资料即可。

服务端保存会话的两个已提交上界，不保存每台设备的消费游标。`last_read_seq` 是用户的已读位置，不是设备消费进度。未读、置顶等字段不进入会话事件流。一个万人群的一次表情变更只追加一条共享事件，在线投递仍有按接收者分发的成本。

### 2.2 复用已有的资料版本

[实体变更表迁移](../server/migrations/00046_add_client_entity_changes.sql)和 [server/internal/store/client_entity_changes.go:15](../server/internal/store/client_entity_changes.go#L15) 已定义 `client_entity_changes`。它按 `(type, entity_id, recipient_id)` 合并变化：`revision` 记录最新版本，`published_revision` 记录发布进度，**不代表某台设备已经收到**。同一实体多次修改可以合并，不能拿它回放历史消息事件。

- 复用 `user`、`app`、`group` 的共享资料版本；不拆分群基础资料版本与成员版本。成员增减或角色变化与群名、头像、公告变化一样，使群版本前进。
- 单聊引用对方用户资料，应用会话引用对应应用，群聊引用群实体。成员昵称、头像等仍归用户或应用实体，不能因一名用户改头像而重发所有群名单。
- 普通消息、已读进度及新增的 `last_event_seq` 不应增加资料版本。沿用现有实体变更回调，验证真实写入路径没有绕过回调或误触发资料更新。
- 启动补齐内置助手使用原生 SQL，早于实体回调注册。只对确实新增或恢复助手成员的群，在同一事务递增 `group` 版本；成员已经有效时重启不改版本。
- `version` 对应的是指定实体，不是用户整份会话目录的版本。没有历史版本记录的可见实体可用 0 作初始版本；首次请求不传版本，不能把无版本记录等同于实体不存在。

## 3. 会话与话题的范围

### 3.1 把展示列表与同步集合分开

当前会话列表会限制展示数量，过滤隐藏会话及非活跃话题，并装配成员、项目、摘要等信息，见 [server/internal/application/conversation/list.go:54](../server/internal/application/conversation/list.go#L54)。该结果不能当作授权清单。V2 状态查询只读必要字段，不调用完整的列表装配路径，不按 P0～P4 做全量优先级排序。

| 场景 | 常规 `state` 是否返回 | 说明 |
|---|---|---|
| 仍有权限的单聊、群聊、应用会话及内置助手 | 是，分页覆盖 | 隐藏和免打扰仍返回相应个人状态；隐藏并不等于退出 |
| 已参与、未归档且有未读的话题 | 是 | 即使很久没有新消息，也要返回 |
| 已参与、未归档且最近 30 分钟活跃的话题 | 是 | 沿用最后消息时间，没有消息时使用创建时间 |
| 已读且长期不活跃、未参与或已归档的话题 | 默认否 | 通过 `ids` 按需查询，仍按现有可读规则校验 |
| 退出、被移出、解散或无访问权 | 不返回受保护数据 | 指定查询明确返回不可用，不能依靠共享事件通知被移除用户 |

**常规状态页不覆盖全部历史话题，也不保证跨页处于同一时点。** 一轮翻页完成后，普通会话缺席只能作为待核对的线索，不能直接判定删除。需要确认时按 `ids` 查询；旧话题缺席可能只是已离开活跃窗口。父会话失权时，相关话题也必须拒绝访问。

### 3.2 父会话成员和话题参与者不是一份名单

话题有自己的会话 ID、消息序号、事件序号和参与者已读进度。父会话成员关系决定基础权限，`conversation_topic_participants` 决定参与状态与常规投递范围。

| 操作 | 保持的服务端语义 |
|---|---|
| 普通用户阅读话题 | 检查父会话有效成员身份、源消息可见性、话题可读状态和历史边界；不能仅按是否参与判断 |
| 普通用户首次发送 | 满足现有发言权限时可在发送事务内自动加入，不要求先手动参与 |
| 添加表情或投票 | 保留各业务已有参与者校验，不从“能读”推断“能操作” |
| 推送话题消息 | 仅面向仍满足父会话权限和源消息可见条件的有效参与者 |
| 发现话题创建与归档 | 在父会话记录 `topic.created`、`topic.archived`。有权查看源消息的父会话成员即使没参与话题，也可从父会话补拉这两类变化 |

旧路径会把父会话名单再次装配在话题上，见 [server/internal/application/conversation/access.go:244](../server/internal/application/conversation/access.go#L244)。V2 话题仅引用父会话和源消息，携带当前账号的 `participating`、`archived` 等状态，**不传父群名单，也不传全体话题参与者**。不能把父群的历史起始序号直接拿来过滤独立的话题序号。

## 4. PostgreSQL 存储与写入

### 4.1 表结构草案

保留[现有消息分区方案](server/message-partitions.md)：`messages` 按 UTC 自然年分区，年内按会话哈希分 32 份。`message_registry` 保证全局标识、会话消息序号和发送幂等键；当前年及上一年为在线历史查询窗口。**事件过期不清理消息分区。**

以下 DDL 仅说明结构，不是可直接部署的完整迁移；部署还需创建周分区并验证写入路径。

```sql
ALTER TABLE conversations
    ADD COLUMN last_event_seq BIGINT NOT NULL DEFAULT 0
    CHECK (last_event_seq >= 0);

CREATE TABLE conversation_events (
    conversation_id UUID        NOT NULL,
    seq             BIGINT      NOT NULL CHECK (seq > 0),
    event_type      VARCHAR(64) NOT NULL,
    message_id      UUID,
    message_seq     BIGINT      CHECK (message_seq > 0),
    revision        BIGINT,
    payload         JSONB       NOT NULL DEFAULT '{}',
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (conversation_id, seq, created_at)
) PARTITION BY RANGE (created_at);

CREATE TABLE conversation_events_2026_12_14
    PARTITION OF conversation_events
    FOR VALUES FROM ('2026-12-14 00:00:00+00')
                 TO ('2026-12-21 00:00:00+00');
```

逻辑事件键为 `(conversation_id, seq)`。PostgreSQL 要求分区表唯一约束包含分区键，物理主键因而包含 `created_at`，**不能单独保证跨分区逻辑唯一**。使用统一事务写入入口分配序号，禁止在其他业务路径自行分配或直接插入事件。不另建事件注册表。

### 4.2 同一笔业务事务写入事件

参考 [server/internal/store/append_messages.go:12](../server/internal/store/append_messages.go#L12)，新增 `store.AppendConversationEventTx`。由调用方持有事务，写入方法返回本次分配的事件序号。普通用户、应用代发及管理操作若触发相同业务变化，必须走同一个业务写入入口，不能仅在 HTTP Handler 或 WS 推送处补记。

```mermaid
sequenceDiagram
    participant A as 业务服务
    participant P as PostgreSQL
    participant R as 实时分发器
    A->>P: 开启事务并按固定顺序加锁
    A->>P: 复核权限、目标消息和业务幂等性
    alt 没有实际变化
        A->>P: 结束事务，不分配新序号
    else 存在实际变化
        A->>P: 更新业务事实，递增会话事件序号
        P-->>A: 返回本次 event_seq
        A->>P: 插入同序号的事件记录
        alt 任一步失败
            A->>P: 回滚业务数据、序号和事件
        else 提交成功
            A->>R: 发布已提交事件及其序号
        end
    end
```

在上述事务中执行：

```sql
UPDATE conversations
SET last_event_seq = last_event_seq + 1
WHERE id = $1
RETURNING last_event_seq;
```

- 必须恰好命中一条会话记录。更新序号时不触碰 `updated_at`、最后消息时间、摘要或未读；不能用全局 `BIGSERIAL` 替代会话内的提交顺序。
- 事务提交后沿用返回的序号，不能为推送重新读取当前最大值。写入失败不发布；发布失败不撤销已提交事实。接口超时、WS 丢失及重复操作都不能凭空产生第二条相同业务变更。

#### 4.2.1 会话行锁：写入前统一加锁，缩短持锁时间

**决策：保留 `conversations.last_event_seq`，不另建序号表。** 发消息与追加事件更新同一行，热点会话的写入仍会排队。目标是避免锁升级造成的相互等待，并缩短每次占用会话行的时间，不承诺同一会话的写入可以完全并行。

**为什么要先改锁再接入事件？** [表情写入](../server/internal/application/message/reaction.go#L101)和[投票写入](../server/internal/application/message/choice_response.go#L59)目前共用 [`lockReactionAccessRows`](../server/internal/application/message/reaction.go#L223)。例如两个事务分别给同一群的两条不同消息贴表情，都能先拿到会话行的 `FOR SHARE`。如果只在事务末尾加上递增 `last_event_seq` 的 `UPDATE`，两者就可能各自等待对方释放共享锁，形成死锁。即使操作的不是同一条消息，也会发生这种冲突。

| 事务场景 | 第一次加行锁时的规则 |
|---|---|
| 应用发起的投票、话题关闭回执与应用删除 | 先按应用 ID 升序锁定相关应用，再锁父会话、话题及业务记录。投票预读的发送者只用于确定锁集合；加锁后重新校验访问范围、消息状态和成员关系，不向已退出或不可用的应用发送回执。删除应用时同样先锁应用，再处理所属群。 |
| 发信、撤回、表情、投票等可能更新会话头的操作 | 对将写入的目标会话直接使用 `FOR UPDATE`。不得先持有该行的 `FOR SHARE` 再升级；不要把成员、消息等其他行一律改为排他锁。 |
| 话题操作 | 先父会话，再话题会话，再话题关系。父会话也可能写入时，从一开始就加更新锁；只校验父会话且保证不回写时可保留共享锁。现有 [`conversationaccess.Load`](../server/internal/application/conversationaccess/context.go#L23) 的加锁分支对父、子会话都用更新锁，不要先走共享锁路径再调用它。 |
| 仅查询同步状态、历史或资料 | 使用普通只读查询，不为获取序号锁定会话行。 |

实施顺序：

1. **事务前**完成参数校验、可提前执行的预检查和外部请求。无锁预读可用于定位父会话，但不能代替锁内授权。链接预览沿用[现有处理方式](../server/internal/application/message/send_transaction.go#L55)，不在等待外部响应时持锁。
2. **事务内**按上表锁定会话，再依次处理涉及的成员及参与关系、目标消息、反应或投票记录。等待取得锁后重新核对权限、撤回状态和幂等条件，不能沿用等待前的判断。仅实际变化才分配序号；业务更新、事件插入一起提交或回滚。
3. **提交后**再进行 WS 分发、网络调用及不影响写入结果的响应装配。提交前仍需确定本次变更的序号和授权范围。不得为缩短事务而把业务记录或事件单独提交。

#### 4.2.2 应用投递与普通发信隔离

普通用户发信及转发先预读收件应用，在锁定父会话前按应用 ID 升序取得 `FOR NO KEY UPDATE` 行锁，锁内重新核对成员和实际接收者。无应用收件人时不需要争抢应用投递锁。投票和话题关闭回执使用相同顺序。这样同一收件应用的发件箱游标按事务提交顺序产生，不需要全局 `appEventMu`。

应用 WS 只在注册重放和提交后投递时按连接串行入队。实时回调以已提交游标为上界，从该连接已入队的位置顺序读取 `app_event_outbox`；后提交的通知先到也能补齐前面的记录。连接入队位置不等于持久 ACK。业务事务不等待连接锁；不同应用的投递无需共用一把进程锁。

重复创建话题和首次创建都先锁父会话再查询源消息对应的话题。若话题存在，在同一事务锁定话题并复核父会话成员权限、源消息可见性及归档状态，禁止事务外补写参与关系。

### 4.3 首批接入范围

| 操作 | 事务内的事实与日志 | 不应发生的副作用 |
|---|---|---|
| 普通消息、附件、转发 | 走已有消息追加与幂等路径 | 不重复写 `message.created` 到事件表 |
| 撤回 | 记录撤回、清理相关状态、追加 `message.revoked` | 不把撤回前正文或仅发送者可见的 `editable_body` 写进共享事件 |
| 更新会议卡片 | 原位更新卡片、递增 `content_version`、追加 `message.updated` 和 `revision` | 保留消息序号和发送时间；共享事件只携带消息位置与版本，正文按当前权限回查 |
| 添加或取消表情 | 实际变化时递增反应版本，记录 `message.reactions_updated` 和 `revision` | 重复请求不增加事件序号；不复制整份用户列表 |
| 提交独立 choice 回答 | 新答复成功写入后记录 `message.choice_updated` | 幂等重试不重复记录；不把个人选项写入共享事件 |
| 提交 UI 选择 | 同一事务保存答案、递增本人 `my_choice_version` 并写入原应用可靠 outbox | 不写公共会话事件，不推进 `last_message_seq`、`last_event_seq` 或其他成员的本人版本；相同答案重试不递增或重复通知 |
| 用户或应用创建、归档话题 | 在同一事务向父会话追加 `topic.created` 或 `topic.archived`，引用父会话的源消息 | 重复创建、重复归档不追加；不改变父会话的消息序号、未读或排序。关闭提示仍是话题自己的系统消息 |
| 群资料、群成员、用户、应用变化 | 沿用实体版本及其发布机制 | 不在第一批再写同义事件 |
| 已读、置顶、隐藏、免打扰 | 更新原业务表，按原规则推送 | 不分配事件序号 |

**兼容期撤回是双写的特例。** [server/internal/application/message/revoke.go:178](../server/internal/application/message/revoke.go#L178) 还会追加“某人撤回了一条消息”的系统消息，旧 HTTP 响应依赖它。保留该系统消息及消息序号；新事件单独指出被撤回的原消息。不能把系统提示与变更事件当成两条新的聊天内容。未来是否取消提示需要单独决策。

### 4.4 周分区与清理

服务端读取下列环境变量，所示为默认值：

```dotenv
CONVERSATION_EVENT_RETENTION_WEEKS=20
CONVERSATION_EVENT_PRECREATE_WEEKS=2
CONVERSATION_EVENT_MAINTENANCE_INTERVAL_HOURS=24
```

- UTC 周一 00:00 切分，左闭右开；当前周起点记为 W，保留下界是 `W - 19 周`。保留约 133～140 天，不是滚动 90 天。预建的两周不占历史配额；稳定运行后正常有 22 个分区。
- 启动时及定时任务按三个独立事务执行，每阶段重新获取同一 PostgreSQL 事务级 advisory lock 并检查分区边界，锁等待上限 3 秒。当前周分区不可用时启动失败；预建未来分区失败则告警并跳过本轮清理；过期分区分离或删除失败仅回滚清理事务并告警。下一轮重试，不撤销已成功创建的分区。缺少当前分区时不能降级为只写业务不写事件。
- 清理只作用于 `conversation_events`；不得清零或复用 `last_event_seq`。事件查询带 UTC 时间下界及会话、序号范围；用执行计划验证跨周索引访问成本。回滚服务不能恢复已删除的分区。

## 5. V2 HTTP 契约

新路由复用现有 `/api/client` 会话认证。身份来自认证上下文，不接受请求体代传账号。V2 按功能分组，`sync` 负责同步和消息定位，`resolve` 按类型查询资料。除下表 8 个 HTTP 接口外，另有 1 个 WS 入口（第 6 节）。**V2 不保留混合资料查询入口；V1 的 `users/resolve` 和 `entities/resolve` 不变。**

| 方法与路径 | 职责 | 默认值与上限（建议初值） |
|---|---|---|
| `GET /api/client/v2/sync/contacts` | 当前账号可见的目录 ID | 按需获取完整快照 |
| `GET /api/client/v2/sync/groups/:id/projects` | 当前成员可见的群关联项目 | 打开群详情或关联变更后按需读取，不加入会话状态页 |
| `GET /api/client/v2/sync/state` | 轻量状态页或指定会话状态，可选附带每个会话的最后一条消息 | 纯状态默认 500、最多 1,000；附带消息默认 50、最多 100；指定 ID 最多 100 个 |
| `POST /api/client/v2/sync/messages` | 消息正文、历史、增量及指定序号 | 每会话默认 20、最多 100；整批最多 30 个会话、500 条消息 |
| `POST /api/client/v2/sync/locate` | 由会话和消息 ID 定位可见序号 | 单项，不返回正文 |
| `POST /api/client/v2/sync/events` | 已提交的历史变更记录 | 每会话默认 200、最多 500；整批最多 30 个会话、1,000 条事件 |
| `POST /api/client/v2/resolve/users` | 按 ID 查询启用用户的资料 | 每批 1～500 个用户 |
| `POST /api/client/v2/resolve/groups` | 查询群资料及当前账号有权读取的紧凑成员名单 | 每批 1～30 个群 |
| `POST /api/client/v2/resolve/apps` | 按 ID 查询可用应用的基础资料，不要求个人使用授权 | 每批 1～100 个应用 |

### 5.1 通用规则

- 时间使用 UTC RFC 3339；实体、消息和会话 ID 使用 UUID。示例中的序号是 JSON 整数，数据层为非负 `BIGINT`；正式冻结协议前需明确超出 JavaScript 安全整数范围时的编码，禁止静默舍入。
- 延续 `success/data`、`success/error` 外层。未认证返回 HTTP 401；非法参数、重复会话任务、矛盾的游标或超出单项上限返回 400。整个请求不可用返回 5xx，不伪造成功空页。
- 批量查询按 ID 独立返回结果。会话无权访问或不可用时返回该项 `error.code=conversation_unavailable`，不暴露受限对象是否存在。可重试的单项故障返回 `retryable=true`，不带推进游标。其他成功项不被取消。
- `sync/messages` 仅按条数分页；`sync/state`、`sync/events` 和三个 `resolve` 接口还限制响应字节数。达到整批预算时，会话任务只能推进至已返回数据的安全边界；尚未开始的会话任务标记 `deferred=true`，无结果游标。资料查询改用 `deferred` ID 数组（第 5.5 节）。不可拆分的单个对象超过硬上限时返回 `item_too_large`，不截断成员名单。
- 查询端按会话批量预取访问关系。消息、事件及资料按当前权限过滤，不能只在 `state` 中鉴权。应用、公开群目录可见不等于可读取群名单或聊天记录。

群项目查询不接受查询参数。服务端在同一只读事务内检查群成员身份并读取关联关系。非群会话、无权访问或不存在时返回 `404 conversation_unavailable`。成功返回 `data.projects` 数组，条目包含 `id`、`name`、`avatar` 和 `description`，没有关联时返回空数组。

### 5.1.1 通讯录：GET /api/client/v2/sync/contacts

不接收筛选、账号或分页参数。只在完整成功后替换整个目录。响应的 `data` 示例：

```json
{
  "directory_mode": "organization",
  "user_ids": ["60000000-0000-4000-8000-000000000001"],
  "joined_group_ids": [],
  "public_group_ids": [],
  "app_ids": [],
  "owned_app_ids": []
}
```

- 2026-12-17：统一使用服务器级组织通讯录。`directory_mode` 固定返回 `organization`，仅用于兼容旧客户端。好友申请、关系管理及精确查找接口已移除。
- 五个集合来自同一个可重复读事务，不需要目录版本表。用户沿用原有账号目录范围；群限活跃群，已加入和公开可重叠；应用遵循授权过滤，自己创建的可见应用是其子集。空集合返回 `[]`，不展开成员资料。
- 目录只列启用用户，V2 按 ID 仍能读取停用用户资料，供历史消息解析。成员可直接私聊，仍遵守拉黑规则。群、项目和应用权限不变。

**升级注意**：开放注册策略不变。升级前确认允许所有启用账号互相查看资料（含邮箱、手机号）并发起私聊。停止旧版服务，备份 `user_friend_requests`、`user_friendships` 和 `app_settings` 后再应用 `00048_remove_friendships.sql`。该迁移删除两张关系表及目录模式列，回滚只恢复空表和默认模式，旧数据须从备份恢复。
- `system.ready` 不携带目录信息。SDK 仅显式刷新时请求 ID，并在本地原子替换。实体 revision 只用于更新对应资料。V2 应用权限变化提示带 `app_id`；明确失去群访问权时 `conversation.removed` 带 `access_revoked: true`，以便立即清理相关资料。

### 5.2 状态：GET /api/client/v2/sync/state

SDK 0.8.0 配套扩展：每项增加 `created_at`、`is_builtin_assistant`、`can_send`、`can_moderate_messages`，话题可带 `topic_name`。基于当前成员角色、父会话状态及发言策略检查；应用访问范围批量校验。仅供当前客户端展示，写操作仍须在服务端重新授权。无需新增服务端表。

每个已授权会话条目还必返认证用户的 `my_choice_version`，无记录时为 0，分页及指定 ID 查询一致。它独立于公共消息和事件序号；客户端在公共序号未变时仍须比较该版本，变化后校准已加载的 UI 选择。快照每批只确认所含消息，答案与版本在同一读视图中取得；版本缺失或非法不能按 0 确认。具体接口和恢复规则见[应用组合消息设计](clients/app-message-design.md#本人版本与快照校准)。

常规查询首轮不传 `cursor`，续页保持 `include_last_message` 不变。省略该参数或传 `false` 时每页默认 500、最多 1,000 个会话；传 `true` 时默认 50、最多 100 个会话。超出对应上限在查库前返回 HTTP 400，避免装配大量完整消息后才按响应字节数截断。

指定查询 `?ids=<uuid1>,<uuid2>` 不与 `limit` 或 `cursor` 混用，无论是否附带消息，最多指定 100 个 ID。指定查询不具备全量语义。

日常重连和周期校准使用默认轻量响应：

```json
{
  "success": true,
  "data": {
    "conversations": [
      {
        "id": "11111111-1111-4111-8111-111111111111",
        "type": "group",
        "entity": {"type": "group", "id": "11111111-1111-4111-8111-111111111111"},
        "version": 85,
        "last_message_seq": 302,
        "last_message_at": "2026-12-14T02:01:00Z",
        "last_event_seq": 52,
        "last_read_seq": 300,
        "last_mentioned_seq": 280,
        "last_choice_seq": 0,
        "my_choice_version": 0,
        "history_visible_from_seq": 1,
        "pinned": false,
        "muted": false,
        "hidden": false
      },
      {
        "id": "22222222-2222-4222-8222-222222222222",
        "type": "topic",
        "parent_conversation_id": "11111111-1111-4111-8111-111111111111",
        "source_message_id": "44444444-4444-4444-8444-444444444444",
        "source_message_seq": 100,
        "participating": true,
        "archived": false,
        "last_message_seq": 80,
        "last_message_at": "2026-12-14T01:50:00Z",
        "last_event_seq": 12,
        "last_read_seq": 75,
        "last_mentioned_seq": 0,
        "last_choice_seq": 0,
        "my_choice_version": 0,
        "history_visible_from_seq": 1,
        "pinned": false,
        "muted": false,
        "hidden": false
      }
    ],
    "next_cursor": null,
    "has_more": false
  }
}
```

`entity` 标识 `version` 属于哪个资料对象。对于 `direct` 是对方用户，`app` 是应用，`group` 是群；话题只关联父会话，不重复携带父群资料版本。个人状态使用当前业务的有效值，例如 `hidden_through_seq` 在有新消息后可能不再生效。未参与话题没有个人已读记录时不虚构已读位置。状态页不装配群公告、群头像、成员或项目列表。

#### 可选返回最后一条消息

首次加载会话列表或查询指定会话时，可请求 `GET /api/client/v2/sync/state?include_last_message=true`，无需为每个会话单独请求最新一条消息。以下是上例群聊的单个会话对象，外层分页结构不变：

```json
{
  "id": "11111111-1111-4111-8111-111111111111",
  "type": "group",
  "entity": {"type": "group", "id": "11111111-1111-4111-8111-111111111111"},
  "version": 85,
  "last_message_seq": 302,
  "last_message_at": "2026-12-14T02:01:00Z",
  "last_event_seq": 52,
  "last_read_seq": 300,
  "last_mentioned_seq": 280,
  "last_choice_seq": 0,
  "my_choice_version": 0,
  "history_visible_from_seq": 1,
  "pinned": false,
  "muted": false,
  "hidden": false,
  "last_message": {
    "id": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    "client_message_id": "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    "conversation_id": "11111111-1111-4111-8111-111111111111",
    "seq": 302,
    "sender": {"type": "user", "id": "33333333-3333-4333-8333-333333333333"},
    "body": {"type": "text", "content": "评审材料已发到群里。"},
    "reaction_version": 0,
    "reactions": [],
    "created_at": "2026-12-14T02:01:00Z"
  }
}
```

- 两种模式都保留 `last_message_seq`（消息流上界）和 `last_message_at`（排序时间，无消息时为 `null`）。V2 不再平铺 `last_message_id`、`last_message_summary`、`last_message_sender`；旧版接口不变。
- 省略参数或传 `false`：不查消息正文，响应中**省略** `last_message`。传 `true`：返回当前账号可见的最后一条真实消息；没有可见消息时显式返回 `"last_message": null`。查询失败不能冒充无消息。
- `last_message` 与 `sync/messages` 的 `messages[]` 复用同一个 `messageResponse` 和可见性规则，包括撤回、引用、附件、表情和投票。话题只取自身消息，不用 `seq=0` 的虚拟源消息占位。返回单条消息不代表此前的历史已连续同步。
- 消息携带正整数 `content_version`，正文修改在同一写事务内递增，`message.updated` 的 `revision` 对应该版本。客户端按此通用版本合并正文与摘要，独立处理反应和本人选择状态；撤回优先于正文版本。既有消息升级后从版本 1 开始，不使用应用扩展里的资源版本或终态名称决定 IM 合并行为。
- 先确定本页授权会话，再按需批量定位 `message_registry`、按分区读取正文并批量装配关联数据。结果不得越过本页各自的 `last_message_seq`，不得逐会话调用 HTTP 接口或逐条查询附属状态。附带正文后仍执行第 5.1 节的字节限制，续页从实际返回的最后一个会话之后开始。

#### 无状态游标分页

常规 `state` 按 `conversations.id ASC` 翻页。会话 ID 唯一且稳定，普通会话和话题按各自的 ID 合并排序。创建时间可能重复，需要用 ID 打破平局；同步不要求按创建先后展示，直接用 ID 即可。新消息、置顶和已读操作不会改变排序位置。

1. 首次请求不传 `cursor`。服务端确定本轮话题活跃截止时间（请求时间减 30 分钟），每页都按当前身份校验授权并应用第 3 节的筛选规则。
2. 续页使用 `WHERE c.id > :last_id ORDER BY c.id ASC LIMIT :limit_plus_one`。多取一条判断 `has_more`，`next_cursor` 使用本页**实际返回的最后一条** ID，不使用多取的那条。末页返回 `has_more=false` 和 `next_cursor=null`。
3. 游标是绑定账号和查询范围的不透明令牌，携带 `last_id` 和本轮话题活跃截止时间。各实例使用相同规则校验，拒绝篡改或跨账号复用。服务端不保存分页结果，不依赖粘性路由，也不跨请求持有数据库事务。

固定截止时间只避免话题因翻页耗时滑出 30 分钟窗口，不冻结数据。UUID 不按创建时间递增；翻页期间新增或刚获得权限的会话若排在游标之前，本轮可能看不到，由实时通知、指定查询或下一轮从头扫描校准。`cursor` 只用于续页，不是跨轮增量水位。

### 5.3 消息：POST /api/client/v2/sync/messages

定位入口 `POST /api/client/v2/sync/locate` 接收 `{conversation_id, message_id}`，返回 `data: {conversation_id, message_id, seq}`。在同一只读事务中核实账号、可见会话、历史起点和在线存储范围；不存在、无权或超出范围均返回 404 `message_unavailable`。不返回正文，不推进设备同步位置。

请求体 `conversations[]` 必填，每项 `id` 必填。每批最多 30 个会话，单会话默认 20 条、最多 100 条，整批最多 500 条。按请求顺序为各会话预留条数；额度不足时缩小分页，指定序号集合不能拆分时或额度耗尽后标记 `deferred=true`。响应超过 8 MiB 不会因此延期或返回 `item_too_large`。同步请求体的 128 KiB 限制和发送时的单条消息校验不变。

四种模式可以放在同一批不同会话中：

| 模式 | 参数 | 返回范围与下一页 |
|---|---|---|
| 最新页 | `id, limit` | 取最新 N 条，继续查历史用 `before_seq=oldest_seq` |
| 增量 | `id, after_seq, through_seq, limit` | 取 `(after_seq, through_seq]`，按 `next_seq` 继续。省略上界时由首个响应固定并返回 |
| 历史 | `id, before_seq, limit` | 严格小于 `before_seq`，选最近 N 条；下一页使用本页最小正序号 |
| 指定序号 | `id, seqs` | 最多 100 个不重复正序号；仅返回存在且可见的记录，不推进连续同步进度 |

`after_seq` 可为 0；`before_seq` 为正数；`through_seq` 只用于增量。区间上界不得高于已提交会话头。`seqs` 不与区间或 `limit` 混用。四种模式最终均按消息 Seq 升序输出。

请求示例：

```json
{
  "conversations": [
    {"id": "11111111-1111-4111-8111-111111111111", "after_seq": 300, "through_seq": 302, "limit": 1},
    {"id": "22222222-2222-4222-8222-222222222222", "seqs": [8, 9]}
  ]
}
```

响应示例（第二项在查询前已失去访问权）：

```json
{
  "success": true,
  "data": {
    "conversations": [
      {
        "id": "11111111-1111-4111-8111-111111111111",
        "messages": [{
          "id": "55555555-5555-4555-8555-555555555555",
          "client_message_id": "66666666-6666-4666-8666-666666666666",
          "conversation_id": "11111111-1111-4111-8111-111111111111",
          "seq": 301,
          "sender": {"type": "user", "id": "33333333-3333-4333-8333-333333333333"},
          "body": {"type": "text", "content": "周五评审同步方案。"},
          "reaction_version": 0,
          "reactions": [],
          "created_at": "2026-12-14T02:00:00Z"
        }],
        "page": {
          "oldest_seq": 301, "newest_seq": 301, "limit": 1,
          "has_more_before": true, "has_more_after": true,
          "through_seq": 302, "next_seq": 301
        }
      },
      {
        "id": "22222222-2222-4222-8222-222222222222",
        "error": {"code": "conversation_unavailable", "retryable": false}
      }
    ]
  }
}
```

`oldest_seq/newest_seq` 仅描述返回页；`has_more_before` 表示还有更早的可见历史，增量模式的 `has_more_after` 仅判断固定上界以内是否还有结果。增量页取 `limit + 1` 条判断是否完成；未完成返回本页处理到的 `next_seq`，确认剩余范围没有可见数据时才推进至上界。最新、历史和指定序号查询不提供可冒充连续增量进度的 `next_seq`。

复用 [server/internal/api/http/client/message.go:146](../server/internal/api/http/client/message.go#L146) 的消息字段和按用户装配规则，包括引用、代发、撤回可见性、反应、投票和话题。复用 `message_registry` 定位消息。不得因查询越过在线历史窗口而读出窗口外正文。

**V2 话题源消息**：查询最新页或历史页且已到达最早一页时，可见且未删除、未撤回的源消息放在与 `messages`、`page` 同级的 `source_message` 中，使用父会话的真实消息 ID、会话 ID 和 Seq。增量和指定序号查询不附带它。`messages` 仅包含话题本身的真实消息；源消息不影响条数、翻页上下界或同步进度。只有 V1 沿用 `seq=0` 虚拟项。

**转发及大响应**：新生成的单条合并转发正文限制为 1 MiB，嵌套项摘要只保留前 100 个字符并在截断时附加省略号，原文不截断。同步旧记录不按体积拒绝合法页面，按最多 100 条的查询额度分组装配并逐条编码。响应暂存超过 8 MiB 后使用 Linux 的私有临时文件（创建后立即解除目录链接），完成查询并释放数据库连接后再发送。部署环境应为临时目录预留写权限及足够空间；8 MiB 是暂存切换阈值，不是消息响应上限。

### 5.4 事件：POST /api/client/v2/sync/events

每项必填 `id`、`after_seq` 和 `through_seq`；`limit` 可省略。范围为 `0 ≤ after_seq ≤ through_seq ≤ last_event_seq`，在同一读视图中校验上界、权限和事件。固定上界可使高频会话的本轮查询结束；并发新产生的事件留到下一轮。

```json
{
  "conversations": [
    {"id": "11111111-1111-4111-8111-111111111111", "after_seq": 50, "through_seq": 52, "limit": 200}
  ]
}
```

```json
{
  "success": true,
  "data": {
    "conversations": [{
      "id": "11111111-1111-4111-8111-111111111111",
      "through_seq": 52, "next_seq": 52, "has_more": false,
      "events": [
        {
          "seq": 51, "type": "message.revoked",
          "message_id": "77777777-7777-4777-8777-777777777777", "message_seq": 80,
          "payload": {"revoked_by": "33333333-3333-4333-8333-333333333333", "revoked_at": "2026-12-14T01:00:00Z"}
        },
        {
          "seq": 52, "type": "message.reactions_updated",
          "message_id": "88888888-8888-4888-8888-888888888888", "message_seq": 95, "revision": 8
        }
      ]
    }]
  }
}
```

事件记录哪些对象变了，不承诺保存当时的完整业务快照。表情与投票可按消息序号批量取最新状态，也可复用既有快照查询。权限过滤在分页判定前完成；禁止泄露不可见源消息、成员、投票详情或撤回前正文。

**过期与分页示例**：假设本轮目标是 800，现存连续可见事件为 500～800，每页限制 200 条。

| 请求 `after_seq` | 命中范围 | `next_seq` | `has_more` |
|---:|---|---:|---|
| 100 | 500～699 | 699 | true |
| 699 | 700～800 | 800 | false |
| 100，另一会话的历史已全部清理 | 空 | 800 | false |
| 100，查询超时或未执行 | 错误或延期 | 不返回 | 不表示完成 |

查询条件是会话 ID、序号区间、周保留下界及授权范围，按 `seq ASC` 取 `limit + 1`。若只读了部分范围，推进到已安全返回的位置；只有查完全部剩余范围才可返回 `next_seq=through_seq`。不能将尚未读取的页、序列化失败或权限丧失解释成历史过期。

**接受的代价：** 过期事件不补偿，不要求清空缓存或重建。长期离线设备可能继续显示已撤回的旧正文或旧投票，直至该记录被重新读取；事件保留不是远程擦除保证。服务端对新请求仍按最新撤回状态和访问权限返回结果。若未来要求所有历史副本强制收敛，须另立恢复契约。

### 5.5 资料：按类型批量查询

`POST /api/client/v2/resolve/groups?include_members=false` 允许成员仅查基础卡片和用户人数。已加入群的这种快照标记 `basic: true`，提供 `member_count`，不读取完整名单，也不返回公告。缺省仍按原规则返回有权读取的完整快照。客户端不能用基础快照的版本直接确认本地已有完整名单。

三个接口使用相同的请求格式，路径决定类型。`items` 非空，每项只传 UUID `id` 和可选的非负整数 `version`。首次读取省略 `version`；已有缓存时传入该对象上次返回的版本，`0` 也是有效版本。重复 ID、非法 UUID、负版本、额外的 `type` 字段、旧的 `entities` 请求体或超过对应数量上限均返回 HTTP 400。

例如，向 `POST /api/client/v2/resolve/users` 查询两个用户，第一个已有缓存，第二个需要完整资料：

```json
{
  "items": [
    {"id": "33333333-3333-4333-8333-333333333333", "version": 7},
    {"id": "99999999-9999-4999-8999-999999999999"}
  ]
}
```

```json
{
  "success": true,
  "data": {
    "users": [{
      "id": "99999999-9999-4999-8999-999999999999", "version": 3, "type": "user",
      "name": "李明", "nickname": "", "avatar": "", "email": "li@example.com", "phone": "",
      "online": true, "last_online_at": null, "updated_at": "2026-12-14T09:00:00Z"
    }],
    "unchanged": ["33333333-3333-4333-8333-333333333333"],
    "removed": [], "deferred": []
  }
}
```

`POST /api/client/v2/resolve/apps` 允许已登录账号按已知应用 ID 查询基础资料，供群聊提及等场景使用。返回的 `apps` 条目含 `id`、`version`、`type`、`name`、`avatar`、`description`、`creator_user_id`、`online`。个人使用授权不影响资料查询；通讯录发现、私聊和管理操作仍各自鉴权。应用不存在、已停用或创建者停用时，即使版本未变也返回 `removed`。

`POST /api/client/v2/resolve/groups` 示例：群资料或成员变更后，使用旧版本请求会得到完整的新快照。

```json
{
  "items": [
    {"id": "11111111-1111-4111-8111-111111111111", "version": 84}
  ]
}
```

```json
{
  "success": true,
  "data": {
    "groups": [{
      "id": "11111111-1111-4111-8111-111111111111", "version": 85,
      "name": "研发群", "avatar": "", "announcement": "周五评审",
      "visibility": "private", "posting_policy": "open",
      "members": {
        "user": {
          "owner": ["33333333-3333-4333-8333-333333333333"],
          "admin": [], "member": ["99999999-9999-4999-8999-999999999999"]
        },
        "app": {"owner": [], "admin": [], "member": []}
      }
    }],
    "unchanged": [], "removed": [], "deferred": []
  }
}
```

- 群资料和成员名单共用一个版本、一次获取。上例按 `成员类型 → 角色 → ID 数组` 分组，避免丢失应用成员角色。约 500 个 UUID 的紧凑数组约 20 KB（未压缩估算），不包含昵称、邮箱、手机号、成员头像等重复字段。
- 每次 `data` 只含当前类型的一个资料数组（`users`、`groups` 或 `apps`），以及 `unchanged`、`removed`、`deferred` 三个 ID 数组。按 ID 匹配结果，不依赖顺序。拿到群名单后，将缺少的用户和应用资料分批交给对应接口查询。
- `unchanged` 表示版本相同且当前仍可复用该资料。未传版本或版本不同时返回最新快照。公开群的非成员始终只收到公开资料，省略 `members`、`announcement` 和 `posting_policy`，不能沿用原成员名单。`removed` 表示对象不存在或无权读取，停用本身不会使 V2 用户资料不可读。
- 三个接口各自限制请求体为 128 KiB，响应预算为 8 MiB，其中为 ID 数组及外层结构预留 32 KiB。整批剩余空间不足时，仅将未返回对象的 ID 放入 `deferred`，调用方按原版本重试这些 ID。单个快照超过可用预算时，返回 HTTP 413 和 `item_too_large`。
- 每批在同一个只读、可重复读事务中检查版本和访问范围。仅为需要快照的用户、应用装配资料和在线状态，仅为需要完整群资料的成员批量读取名单。三个接口共用 `client_entity_changes`，不新增版本表。

## 6. WebSocket V2

客户端连接池每 10 秒发送原生 Ping，30 秒未收到 Pong 则关闭连接。浏览器不向脚本暴露控制帧，V2 支持在同一连接发送 `{"v":2,"kind":"request","method":"system.ping","id":"ping-1"}`，服务端只返回带对应 `reply_to` 的成功响应（空对象），不广播、不推进消息或已读水位。探活不替代断线后的 HTTP 校准。先部署服务端，再部署客户端。

`GET /api/client/v2/ws` 通过 HTTP Upgrade 建立新连接；旧入口仍为 `GET /api/client/ws`。由路由确定版本，不使用 `?v=2`。继续复用鉴权、Origin 校验、连接池、心跳和用户在线状态。同一账号下不同连接可以使用不同版本。

```mermaid
flowchart LR
    A[已提交的业务变化] --> D[按权限选取接收人及连接]
    D --> V{连接协议版本}
    V -->|V1| O[原事件名和原响应结构]
    V -->|V2| N[带数据流和进度的事件]
    O --> P[共享连接池与写循环]
    N --> P
    P --> S[对应连接]
```

| `stream` | 事件示例 | 进度与行为 |
|---|---|---|
| `system` | `system.ready` | 必须先于该连接的业务帧；仅表示连接及实时订阅已就绪 |
| `message` | `message.created` | 外层 `seq` 等于消息 Seq；保留消息及按接收人计算的免打扰信息 |
| `conversation_event` | `message.updated`、`message.revoked`、`message.reactions_updated`、`message.choice_updated`、`topic.created`、`topic.archived` | 复用事务返回的事件 Seq，目标消息位置另传 `message_seq` |
| `entity` | `group.updated`、`user.profile.updated`、`app.profile.updated` | 发送实体类型、ID 和版本，不广播完整群名单 |
| `personal_state` | `conversation.read_updated`、`conversation.pin_updated`、`conversation.mute_updated`、`conversation.removed`、`message.ui_choice_updated` | 仅向相关账号投递；不引入用户事件游标 |
| `ephemeral` | `conversation.status`、在线状态变化 | 无序号，不持久化、不重放 |

`message.ui_choice_updated` 仅提示回答者自己的已认证设备，载荷为 `{conversation_id,message_id,my_choice_version}`，不含答案、统计或公共事件序号。提示可丢失、重复或乱序，重连、前台恢复和周期状态校准通过 `my_choice_version` 发现差异，再读取当前快照；不保存或重放个人回答事件流。普通独立 choice 仍使用公共 `message.choice_updated`。

`user.profile.updated` 的旧式即时通知（`user_id`、`updated_at`）只发给 V1 连接。V2 仅由实体变更发布任务推送，`stream=entity`，`payload` 统一为 `type`、`id`、`version`，不再混入旧格式。同一账号的不同连接按各自协议版本分发。

话题创建和归档的 V2 帧以父会话为外层 `conversation_id`，`seq` 是该父会话的事件序号。`payload.message_id`、`payload.message_seq` 指向源消息，`payload.topic_id` 指向话题。HTTP `sync/events` 中相同的源消息字段位于事件顶层，`payload.topic_id` 不变。V1 保留原来的话题通知格式。普通话题回复、回复撤回和表情变更不额外写父会话事件；最近回复预览在读取父消息时刷新。

与 `sync/events` 示例中同一条表情变更对应的 WS 帧：

```json
{
  "v": 2, "kind": "event", "id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  "stream": "conversation_event", "event": "message.reactions_updated",
  "conversation_id": "11111111-1111-4111-8111-111111111111", "seq": 52,
  "payload": {
    "message_id": "88888888-8888-4888-8888-888888888888",
    "message_seq": 95, "revision": 8
  }
}
```

`id` 是传输帧标识，不能用作消费游标。持久事件以 `(stream, conversation_id, seq)` 对齐 HTTP 记录；HTTP 的 `type` 与 WS 的 `event` 表示同一事件类型。继续支持 `request/response`、`method` 和 `reply_to`，版本检查、错误响应和普通响应均使用连接版本。V1 的撤回仍按原 `message.updated` 及系统提示路径投递。

注册连接与排入 `system.ready` 之间必须防止其他推送抢先出队。发送缓冲区满时沿用断开慢连接的策略。WS 不承诺恰好一次，不引入普通用户 ACK 或每设备重放；即便最后一帧丢失且后续无新帧，仍能用 `state` 发现序号差异。现有连接池按进程维护，若多实例之间没有实时分发通道，不能承诺跨实例即时送达；HTTP 恢复和状态续页均不依赖连接落在哪个实例。

## 7. 交付顺序与回退

| 阶段 | 服务端工作 | 进入下一阶段的条件 |
|---|---|---|
| 1. 资料查询 | 分别部署 V2 用户、群组、应用查询，复用实体 Revision；V1 旧接口保留 | 三类数量上限、版本、成员角色、授权和 V1 契约测试通过 |
| 2. 存储 | 增列、建表、周分区创建和维护、事务追加方法 | 跨周可写、回滚无孤立事件、并发序号验证通过 |
| 3. 业务接入 | 撤回、表情、投票、话题创建及归档的写入口记录事件；此时不开放 V2 同步 | 所有实例均已具备写入能力，不再有未升级的写入者 |
| 4. 查询与推送 | 上线 3 个同步查询和 V2 WS，按账号灰度 | HTTP 与 WS 的序号及目标一致，V1 仍可正常使用 |
| 5. 放量 | 验证热点群、万级会话、长离线恢复及多实例 | 锁等待、响应耗时、体积和分区维护达到评审确定的目标 |

历史变更不反向编造。存量会话从 `last_event_seq=0` 开始；首次建立 V2 基准时以当前可见业务快照为准，不能宣称可追溯到启用事件写入之前。灰度回退优先关闭 V2 读入口和 WS，保留事件写入及已有分区。若必须回退到不写事件的旧版本，重新开放前必须重新建立受影响范围的基准，不得将写入空窗当成正常过期。V1 下线不属本期。

### 7.1 验收用例

| 验证场景 | 必须观察到的结果 |
|---|---|
| 同群不同消息并发表情、投票 | 用两个 PostgreSQL 连接，事务 A 取得会话更新锁后暂停，事务 B 在第一次加锁处等待；A 提交后 B 继续并复核状态。两笔有效变更得到不同且递增的事件序号，不出现共享锁升级死锁。再让 A 回滚，确认不残留事件或序号增量 |
| 热点群并发发信、撤回、表情、投票及话题写入 | 验证父子加锁顺序、消息与事件序号分别正确；以不同群并发为对照，记录持锁时长、锁等待、死锁次数及发信 P95/P99，确认没有把无关会话串行化 |
| 应用拥有的群内投票与应用清理并发 | PostgreSQL 连接 A 锁定应用后，连接 B 等待应用锁时不得持有群会话锁；A 应能用 `FOR UPDATE NOWAIT` 取得群行，释放后 B 可继续 |
| 话题创建、归档及重复操作 | 非参与者能从父会话补拉可见的两条事件，序号与 V2 WS 一致；不可见源消息不返回相关事件。归档回执写入失败时，话题状态、关闭提示、父事件与序号一并回滚 |
| 事件插入失败、主事务回滚、相同操作重试 | 事实和事件一同回滚；重试不新增重复变化，失败事务没有 WS 事件 |
| 提交后中断推送，或混合 V1/V2 连接 | 保留期内 HTTP 可补查；相同事件序号一致；旧连接收不到 V2 帧 |
| 同一账号同时建立 V1、V2 连接后修改头像 | V1 仍收到即时资料通知；V2 不收到旧格式通知，实体变更发布后收到对应版本的通知 |
| 事件已部分或全部过期、分页中途跨周 | 只跳过服务端确认的范围；目标上界不漂移，未执行或失败项不推进 |
| 状态查询跨实例续页、删除前页记录、在游标前新增会话 | 未变化的可见记录不重不漏；新增项下一轮可见，不因单轮缺席误删；话题活跃截止时间跨页一致 |
| 列表翻页中途权限变化、群成员退出、新成员入群 | 续页按当前权限过滤，不暴露源消息不可见的事件、成员或历史正文；拒绝跨账号复用游标 |
| 话题未参与、沉默、归档、首次发言或被移出父群 | 常规筛选、指定查询、发言和投递分别符合第 3 节；不重复返回父群名单 |
| 同一群连续改名、修改角色，用户改头像 | 群资料与成员共用版本；用户头像独立变化；无权获取名单时不得走旧权限缓存 |
| 分别调用 `resolve/users`、`resolve/groups`、`resolve/apps` | 500、30、100 项分别可查，各自超出 1 项返回 400；拒绝混合请求。撤销个人使用授权后仍可复用同版本应用资料，应用不可用时返回 `removed`，V1 两个查询入口仍可用 |
| `state` 常规分页和指定查询分别省略参数、传 `false`、传 `true` | 默认及 `false` 不查正文且无 `last_message` 字段；`true` 与同一读视图下最新可见的真实消息一致，无可见消息返回 `null`。验证撤回与话题可见边界、批量查询次数和字节截断后的续页位置 |
| `state` 分页查询超过 100 个会话 | 附带末条消息时默认返回 50 个，`limit=100` 可用、`limit=101` 返回 400；纯状态仍允许 `limit=101` |
| 10,000 个会话、一个群下大量历史话题、批量大群查询 | 状态查询不加载全量成员；分页可结束；各接口遵守第 5.1 节的限制，延期可识别 |
| `sync/messages` 前 5 个会话各请求 100 条，合计正文超过 8 MiB | 前 500 条完整返回；第 6 个会话因条数额度耗尽而延期，不推进其游标 |
| 多实例同时执行维护、未来分区建表失败 | 维护互斥、可重入；保留现有分区并告警，不出现业务成功而事件缺失 |
| 旧分区删除被依赖阻止 | 清理失败只告警，当前周及未来分区仍在，旧分区仍挂载；下一轮可重试 |
| 单连接池、乱序应用通知与重放 | 暂停一次提交后的回调不阻塞另一个事务；同一连接的发件箱事件依次入队，延迟回调不重复入队 |
| 话题历史 limit=1 | 单条真实回复与独立源消息分别返回，游标不包含父消息序号 |

### 7.2 上线前评审与监控

- **服务端与数据库维护者**：用真实 PostgreSQL 验证锁顺序、跨周查询 `EXPLAIN (ANALYZE, BUFFERS)`、分区维护锁超时。记录事件写入耗时、锁等待、死锁重试、各周分区体积及未来可写周数。
- **接口维护者**：确定游标编码及校验规则、数字精度、错误码、每批字节上限及单个超大群的处理规则。监控接口 P95/P99、响应字节数、延期项、无效游标和权限拒绝，不记录消息正文与凭证。
- **发布负责人**：核对旧版回归、混合连接、断连补拉、事件写入覆盖和回退演练结果。监控 WS 投递失败、慢连接断开及新旧协议占比。上述用例是上线门槛，不是已完成的测试结果。

## 8. 源码索引

| 关注点 | 当前实现入口（相对仓库根目录） |
|---|---|
| 业务数据、序号与历史查询 | [server/internal/store/models.go:275](../server/internal/store/models.go#L275) · [server/internal/application/message/partitioned_storage.go:23](../server/internal/application/message/partitioned_storage.go#L23) |
| 群版本及成员变化 | [server/internal/store/client_entity_changes.go:289](../server/internal/store/client_entity_changes.go#L289) · [server/internal/api/http/client/entity_sync.go:18](../server/internal/api/http/client/entity_sync.go#L18) |
| V2 资料查询 | [路由与上限](../server/internal/api/http/client/sync_v2.go#L37) · [请求与响应](../server/internal/api/http/client/resolve_v2.go) · [版本与访问范围](../server/internal/application/entitysync/compact.go) |
| 话题范围与权限 | [server/internal/application/conversation/list.go:349](../server/internal/application/conversation/list.go#L349) · [server/internal/application/conversationaccess/context.go:107](../server/internal/application/conversationaccess/context.go#L107) · [server/internal/application/message/conversation_access.go:70](../server/internal/application/message/conversation_access.go#L70) |
| 变更写入位置 | [server/internal/application/message/revoke.go:97](../server/internal/application/message/revoke.go#L97) · [server/internal/application/message/reaction.go:169](../server/internal/application/message/reaction.go#L169) · [server/internal/application/message/choice_response.go:136](../server/internal/application/message/choice_response.go#L136) |
| WS 入口、版本校验及分发 | [server/internal/httpserver/server.go:342](../server/internal/httpserver/server.go#L342) · [server/internal/realtime/connection.go:71](../server/internal/realtime/connection.go#L71) · [server/internal/httpserver/message_application_adapters.go:13](../server/internal/httpserver/message_application_adapters.go#L13) |
