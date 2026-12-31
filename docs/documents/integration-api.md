# OIDC 集成 API

这些接口由接入方后端调用，地址前缀为 MagicChat 的公开 origin + /integrations/v1。请求使用 Authorization: Bearer 及 OIDC Access Token，不接受 ID Token、MagicChat Cookie 或原生登录令牌代替。

返回 JSON 为接口自身对象，不使用 /api/client 的 success/data 包装。接口不缓存；带浏览器 Origin 或 Sec-Fetch-Site 的新集成接口请求返回 403。目录、项目关系检查与文档通知共享每客户端、每操作者每分钟 120 次的数据库配额（机器项目检查以客户端为单位）。sessions/check、memberships/check 与 relationships/check 共享每进程、每客户端每秒 200 批、突发 200 批的独立配额，避免持有同一条限流数据库行锁；超限返回 429 与 Retry-After。sessions/check 保持原有响应契约。

## 权限与端点

| 方法与路径 | Token 类型 | scope |
| --- | --- | --- |
| GET /users | 用户 | directory.users.read |
| GET /groups | 用户 | directory.groups.read |
| GET /projects | 用户 | directory.groups.read；客户端还需获批服务范围 directory.projects.check |
| POST /memberships/check | 服务 | directory.memberships.check |
| POST /project-relationships/check | 服务 | directory.projects.check |
| POST /sessions/check | 服务 | identity.sessions.check |
| POST /notifications | 用户/服务 | 按消息类型批准的通知范围 |
| POST /relationships/check | 服务 | directory.relationships.check |
| POST /conversations/direct | 用户 | messages.notifications.send |

用户 Token 来自授权码流程，通知请求不能另行指定发送者。服务 Token 通过 /oidc/token 的 client_credentials 获取，沿用 HTTP Basic Client ID + Client Secret 认证及 audience=magicchat-integrations。两类 Token 不能互换。每次使用都核对当前客户端批准；用户委托还校验账号与父登录。

## 目录分页

三个 GET 端点均接受 query、limit、cursor：

- query：可选，按名称忽略大小写搜索，用户还支持按完整登录账号（邮箱）精确匹配，不返回邮箱和手机号。
- ids：仅用户和群组，最多 100 个重复参数，例如 ids=u1&ids=u2，和 query 互斥；不可见项省略。
- fields=id,member：群组轻量枚举，可和 ids 或 query 一起使用。
- limit：默认 50，范围 1–100。
- cursor：上次返回的 next_cursor；为空表示第一页。

按稳定 UUID 升序分页，每页重新执行权限检查。删除、退群等并发变化可能使页内容变化；不返回全局总数。游标签名绑定客户端、批准版本、操作者、目录、筛选和页大小；调用方不应自行解释 cursor。

用户目录遵守现有“组织通讯录/好友通讯录”模式，只返回启用账号：

    {"items":[{"sub":"用户UUID","name":"张三","avatar":"https://chat.example/avatar.webp","active":true,"can_share":true,"can_notify":true}],"next_cursor":""}

sub 与 OIDC userinfo 一致。接口不返回邮箱、手机号、密码摘要或登录凭据。

群组目录只列当前用户所属的有效群组：

    {"items":[{"id":"群聊UUID","name":"产品讨论","avatar":"","member":true,"can_share":true,"can_notify":true}],"next_cursor":""}

群组目录按当前操作者的有效成员关系返回；无需另建通知应用或将应用拉入群。群组禁止发言或客户端未获批通知 scope 时 can_notify 为 false；不据此取消已有资源授权。

项目候选是可选的兼容关系查询，仅返回当前项目负责人或当前关联群聊成员可访问的非个人项目：

    {"projects":[{"project_id":"项目UUID","name":"官网改版"}],"next_cursor":""}

项目查询不新建、不绑定文档，也不授予项目成员任何 MagicDoc 权限。独立文档工作台无需调用此接口。

## 群组与项目关系检查

群组检查不要求先遍历目录：MagicDoc 直接提供相关群聊 ID，MagicChat 只检查该客户端登记的会话及其当前所属群组。项目检查仍要求先用用户 Token 查询 /projects，所得候选有效十分钟。

然后使用同一客户端的服务 Token，携带 OIDC ID Token 中的 sub/sid：

    {"checks":[{"subject":"用户UUID","sid":"该客户端OIDC sid","group_id":"群聊UUID"}]}

每次 1–100 项，拒绝未知字段、混用对象类型或无效 UUID。群组结果按 subject、sid、group_id 匹配。项目检查将 group_id 替换为 project_id，并保留原 checks/active 响应。

    {"items":[{"subject":"用户UUID","sid":"该客户端OIDC sid","group_id":"群聊UUID","member":true,"valid_until":"2026-12-16T03:00:05Z"}],"valid_until":"2026-12-16T03:00:05Z"}

- 会话与群成员检查按批读取当前登记、父登录、账号及成员关系，不使用目录枚举时缓存的结果，SQL 次数不随条目数增长。可选项目检查仍逐项解析父登录及项目候选，不能套用群成员批量性能结论。
- 群组须有效且操作者仍是成员；客户端须保有对应 API scope，无需应用入群。
- 未登记、其他客户端、项目候选过期、已退出登录、已停用账号、不存在/无权限的对象统一返回 active/member=false，不揭露原因。
- 有效租约最长为本次开始时间后五秒，且不超过父登录截止时间。调用方应采用每项 valid_until，并结合本地请求开始时间约束，不用响应延迟延长租约。
- 项目响应的 relation_version 只标识这次观测，不能作为单调版本、持久权限或无限缓存依据。
- 此接口只检查当前用户和群组/项目的关系事实，不创建文档绑定，不实现旧设计中的 purpose=create/attach/access 资源状态机。具体文档归属和权限仍由文档服务判断。

## 通用通知

新接入统一调用 POST /integrations/v1/notifications。message_type 区分消息处理方式，content 由第三方服务提供：

    {"integration_id":"task-service","operation_key":"complete-01","message_type":"text","content":{"type":"text","content":"任务已完成"},"targets":[{"type":"user","id":"用户UUID"}]}

用户消息需要用户 Access Token 及 messages.notifications.send，可发送 text、markdown、card；content.type 必须与 message_type 相同，内容仍由普通应用消息处理器验证。发送者使用用户 Token 对应的账号及其姓名、头像，不展示服务代发标识。接收范围、群成员/发言限制、好友和拉黑策略仍在发送时核验。调用方 client_id 与操作者仅在服务端回执中记录。按目标返回 sent/failed、message_id 和 retryable，目标排序去重后绑定操作键；成功目标不重发。

message_type=document 使用 messages.documents.send，携带 resource_id、title、format、可选 source、targets 和 operation_key。标题和格式由来源服务提供；来源服务应在授权提交后发送通知。通知和卡片不生成文档授权。

后台事件使用 message_type=event、content 和 operation_key，需要服务 Token 及 notifications.events.send。content 使用 notifications-v1 信封，包含 event_id（UUID）、integration_id（当前 Client ID）、event、version、created_at、payload，可用 recipients 指定至多 100 个用户 UUID。任意获批客户端均可投递通用业务事件，接收方通过持久流向各副本在线客户端发布。

会议类事件额外携带 session_id，由专用平台来电适配器处理版本、取消及设备通知。content.payload 可携带 notification 对象：actor_id、actor_sid、conversation_id、message_type 和 content；发送者必须通过该客户端登记的 OIDC subject/sid 校验，不能任意指定账号。消息内容由来源服务提供，写入时复用普通用户消息权限，姓名和头像来自账号资料。用户 Token 不能发送后台事件；后台事件范围仅批准给受信任服务。操作键以客户端隔离，同键内容变更返回 409；回执和业务处理同事务提交。事件不授予资源权限。

POST /conversations/direct 接收 {"user_id":"目标用户UUID"}，复用普通私聊的账号、好友及拉黑检查，返回 conversation_id；重复请求返回同一会话，不发送消息。

## 通用关系事实

POST /integrations/v1/relationships/check 使用服务 Token 及 directory.relationships.check。最多 100 个 checks，每项绑定自己的 subject/sid，可选 request_id 在结果中原样返回，用于绑定批量请求。operation 可取 profile、member、member_ids、roles、members、direct、ring、visible_conversations、conversation_active。仅返回该登记父登录有权读取的聊天事实；群聊只校验当前用户成员资格，不要求应用入群。

接口不接受会议/文档描述、目标授权登记或任意用户冒充。读取其他成员须先证明操作者仍是同一会话成员；资料不返回邮箱或电话。每项返回原 subject/sid/operation、allowed、valid_until 及对应事实，期限不超过请求开始后五秒或父登录截止。批量群成员持续校验优先使用 memberships/check，其 SQL 次数不随条目数增加。

## 文档通知

后台在 OIDC 客户端中配置通知 scope，调用方身份直接使用 OIDC Client ID。来源服务负责在发送前检查自己的资源权限，本服务直接处理获批服务提交的内容，不回调资源权限接口。

`integration_id` 直接使用 OIDC Client ID，不新增第二个集成 ID 配置项。推荐请求：

```json
{"integration_id":"document-service","message_type":"document","resource_id":"d1","title":"需求说明","format":"document","operation_key":"share-01","targets":[{"type":"user","id":"用户UUID"},{"type":"group","id":"群聊UUID"}]}
```

请求使用用户 Access Token；`targets` 为 1–100 项，目标类型为 user/group，ID 为 UUID。重复目标去重、按类型和 ID 排序后计算摘要。资源 ID 为 1–128 位字母、数字、下划线或连字符，首位为字母或数字。`operation_key` 为 1–128 位可打印 ASCII，不含空白；接入方应生成随机唯一值。操作键只使用正文的 `operation_key`，不接受 `Idempotency-Key` 请求头。

返回 HTTP 200，逐目标表示投递结果：

```json
{"sent":1,"results":[{"type":"user","id":"用户UUID","status":"sent","message_id":"消息UUID","retryable":false},{"type":"group","id":"群聊UUID","status":"failed","code":"group_muted","retryable":false}]}
```

- `sent` 统计这次操作中成功入库的去重目标总数，包含重试前已成功的目标；不承诺已读。
- 同一客户端、操作者和操作键绑定规范化请求摘要；仅调整目标顺序或重复次数视为相同请求。同键更改资源、标题、格式、目标返回 409 `idempotency_conflict`。投递暂时失败也保留操作键绑定。
- 成功目标返回原消息 ID；永久失败保留原结果；只重新发送 `retryable=true` 的目标。临时失败可能带 `retry_after` 秒数，响应头 `Retry-After` 取最短可重试等待时间。
- 永久错误包含 `group_muted`、`target_unavailable`、`delivery_rejected`；临时错误包含 `rate_limited`、`temporarily_unavailable`。调用方保留已授予的文档权限并单独呈现通知结果。
- 幂等回执在数据库保存至少 30 天，不随用户 Token、授权撤销或进程重启清除。操作回执自身承担跨实例互斥，不把不同用户的分享串在同一个客户端锁上。
- 每个目标仍由现有消息服务重查操作者、群发言、私聊/好友/拉黑及接收授权策略。单目标失败回滚自己的消息写入，其他目标继续；消息与结果回执一起提交。外层事务失败时不推送。
- 来源服务先完成自己的授权，再提交通知；重试仍核验当前用户委托和待投递目标。已完成目标复用回执，不重新发送。

标题由请求的 title 提供，必须是非空 UTF-8，最多 500 字符且不含控制字符。format 支持 rich、docx、xlsx、pptx、md、pdf，以及语义类型 document、markdown、spreadsheet、presentation、diagram；可带扩展名前的点，大小写统一为小写，省略时默认为 document。source 可省略，或取 native（新建在线资源）、upload（上传文件），其他值返回 400。相同文件后缀的在线资源和上传文件必须通过 source 区分：

| 文件来源 | format | source | 卡片类型 |
| --- | --- | --- | --- |
| 新建文档 | rich | native | 在线文档 |
| 新建表格 | xlsx | native | 在线表格 |
| 新建幻灯片 | pptx | native | 在线幻灯片 |
| 上传 Word | docx | upload | Word 文档 |
| 上传 Excel | xlsx | upload | Excel 表格 |
| 上传 PPT | pptx | upload | PowerPoint 演示文稿 |
| Markdown | md | 可省略 | Markdown 文档 |
| PDF | pdf | 可省略 | PDF 文档 |

语义类型 document、spreadsheet、presentation 在没有 source 时分别展示在线文档、在线表格和在线幻灯片；docx、xlsx、pptx 在没有 source 时分别展示 Office 文件类型。服务将规范化后的 format 和 source 保存到卡片消息体，三端据此显示图标、类型和打开入口；转发和合并记录保留这些展示字段。它们不授予资源权限。无效标题、格式或来源返回 400。卡片由本服务生成 /documents/external/{client_id}/{resource_id}，请求不能替换资源打开地址。三端通过当前文档模块配置打开指定资源，访问权限由来源服务检查，卡片转发不新增资源授权。




实时发布在提交后执行，HTTP 写回失败不抑制投递。进程在提交后崩溃可能漏掉即时推送，客户端后续同步仍能取到已保存的消息；同键重试不会重复创建消息。

## 错误与上线

主要状态：400 参数错误；401 无效、过期或类型错误的 Token；403 缺少 scope 或来源/目标/资源 origin 不允许；409 幂等冲突；429 超限；503 未启用、通知投递未接入或身份存储暂时故障。500 表示无法可靠读取/写入状态，调用方不得据此使用过期成员缓存放行。集成错误返回 code 与 request_id，同时保留 error 字段。

集成状态和幂等回执复用 oidc_records。升级需应用现有数据库迁移，包括 00070 的模块配置字段和 00071 的批量查询索引；无需另建通知 ACL 表。过期速率记录与项目候选在请求时清理；候选到期后不可再使用。通知回执不按 Token 到期时间清理。

实现验证覆盖 SQLite 下的权限、目录隔离、分页、批量范围、退群/退出失效、幂等冲突和事务回滚，以及实际消息服务的操作者审计和提交后投递。容量验证方法及执行命令见[验证指南](magicdoc-contract-verification.md)。

## 原生无交互登录

`/api/client/auth/oidc-bootstrap` 接受当前账号 Bearer 登录态，绑定一个经过完整 OIDC 参数验证的 authorize_url 和 view_transaction，返回 30 秒的一次性凭据。原生端只向本 issuer 的 `POST /oidc/native-code` 发送表单 code/view_transaction；端点不接收浏览器 Origin/Fetch 元数据，不签发登录 Cookie，只返回授权码和原 state。事务被消费后不可重放；RP 仍需在 token 端点验证 client_secret_basic、PKCE 和 nonce。原生登录不会改变认证时间，也不能满足要求重新认证的 prompt=login/max_age。
