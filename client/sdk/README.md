# MagicChat Client SDK · 0.24.0

升级顺序：先部署兼容旧请求头的服务端，再更新客户端。新版原生端只发送 `X-MagicChat-Native-Session: 2`，浏览器仍使用 Cookie。升级前请发完待发消息、保存草稿并关闭旧页面。新存储目录和原生凭据标识不迁移旧数据，可能需要重新登录。

独立的 IM SDK，使用 Rust/WASM 内核、纯 TypeScript API 和异步宿主。首版供开发集成与验证，不依赖 React，不需要改造已有客户端。协议以仓库的 `docs/server-sync-v2-design.md` 为准。

**0.24.0 同版本重建提示：** `client.request` 不再提供项目、任务、群与项目关联、文档路由和筛选。通过该入口调用旧路由时，不会联网，返回 `request_not_allowed`。桌面项目封面读取方法已移至应用层。请重新构建并配套替换 JS、Worker、WASM、声明及移动端原生库；不要混用旧版同号包。聊天里的实体名片仍按消息协议解析，不加载对应业务数据。

当前账号数据库为 SQLite v9，升级保留既有消息和草稿，升级后的账号库不能用旧内核打开。JS、Worker、WASM、声明和移动端原生包须配套更新；下文历史版本说明仅描述对应版本的升级要求。

公开消息联合类型新增 UI 正文及转发子项的摘要回退分支，消费方的穷尽匹配需增加相应处理。

## 1. 发行包与运行环境

构建的 `magicchat-client-sdk-0.24.0.tgz` 包含内核、ESM、类型声明和 Web SQLite WASM。Android AAR 和 iOS Swift Package 需分别重建。浏览器请整体替换 Worker、相对目录和 WASM，移动端同步替换原生包。

```sh
npm install ./magicchat-client-sdk-0.24.0.tgz
```

| 入口 | 作用与要求 |
|---|---|
| `@magicchat/client-sdk` | `createClient`、类型及 `SDKError`。每个实例只服务一个已认证账号 |
| `@magicchat/client-sdk/desktop` | Node Worker、原生会话、`node:sqlite`、`ws`。以 Node 26 验证，建议 Node 24 或更新版本。Electron 须允许工作线程读取随包发布的 JS 与 WASM |
| `@magicchat/client-sdk/web` | 模块 Worker、同源 Cookie、Web Locks、SQLite WASM OPFS SAH Pool。要求安全上下文和浏览器支持；不支持时明确失败，不降级为易丢失的内存库 |
| `@magicchat/client-sdk/mobile` | `nativeMobileHost` 对接随包交付的 Android、iOS 引擎；`mobileHost` 和 `runMobileEngine` 供其他自有宿主使用 |
| `@magicchat/client-sdk/runtime` | 自有平台接入的协议驱动，定义 `Platform`、`Database`、`Core` 及帧类型 |
| `@magicchat/client-sdk/messages` | 无平台依赖的正文解析和消息类型 |
| `@magicchat/client-sdk/preferences` | 作用域偏好存储工厂和后端接口，不需要账号实例 |
| `@magicchat/client-sdk/web/preferences` | 首屏可同步读取的 Web 偏好，不启动 Worker |
| `@magicchat/client-sdk/core.wasm` | 三端共用的内核模块，单实例对应一个账号，禁止跨账号复用已初始化的模块实例 |

### 从 0.23.0 升级

Web 去掉单独的 `stage / prepareSend / flush` 队列。三端统一用 `drafts.open(id)`；首屏要立即输入时用 `drafts.bind(id)` 同步取得句柄，订阅 `watch((state, ownEdit) => ...)` 并处理 `ready` 的读取错误。更新直接调用 `update`，持久化由 SDK 防抖。页面离开调用 `close()`，切后台调用 `flush()`；同一 Client 的其他页面不受影响。

- `body` 是当前可编辑内容。调用 `send(snapshot, compose, replyId?)` 后原文移到 `submittingDraft`；此时仍可 `update` 和 `flush` 下一句。只有消息和下一句的变更在同一事务提交后才算本地受理。不要在成功回调中再清空输入。
- 明确未受理时恢复两段正文并移动提及位置；`pendingReview` 非空时暂停提交，展示上一条并让用户先核对队列和记录。`resolveReview(review, false)` 只保留后续编辑，`true` 将原文合并回输入框，两者都不会发送。`sendOther('media' | 'transcript', dispatch)` 保留原草稿，只落盘核对类型，不保存音频和临时路径。
- `review` 和 `following` 是保留的恢复字段。仍使用 SQLite v7，可读取已有草稿和旧版核对记录；不可混用旧版内核和新 JS。`npm run check:consumer` 校验 0.19～0.24 的消费示例。

### 从 0.22.0 升级

**破坏性变更**：草稿编辑器不再接受 `editor.send(body)`。传入展示时持有的快照，以及把该快照转换为消息正文的同步函数。快照只在当前编辑会话内有效，不要序列化后传回或在点击发送时取新快照配旧正文。编辑器共享同一会话的状态；自动保存不会使未编辑的正文失效。

```ts
const editor = await client.drafts.open(conversationId)
try {
  editor.update({ text: '收到' })
  const snapshot = editor.current()
  const row = await editor.send(snapshot, draft => ({ type: 'text', content: draft.text }))
  // 此时仅表示本地已受理，不表示已投递。
  if (row.parsedBody?.type === 'text') console.log(row.localId)
} finally {
  await editor.close()
}
```

- 旧快照或持久化版本冲突时以 `draft_changed` 拒绝过期提交。重新读取草稿并让用户核对，不自动重发。底层 `messages.send({ consumeDraft, ... })` 保持原语义：版本不符仍可受理但不会清除新草稿。不要对同一会话混用两种编辑方式。
- 主动 `close()` 和 `logout()` 立即停止接收新操作，等待草稿写入，随后释放 Worker。草稿失败仍执行关闭或尝试登出，并报告错误。账号交接前草稿保存失败时，原账号保持可用，修复存储后可重试。已失效的账号或故障 Worker 无法保证落盘。Web 退出时仍有同步备份保护。
- 完整消息按 `sendStatus` 区分。`sent` 具有服务端 id 和 seq，待发、重试、失败消息使用 localId 和 clientMessageId，不能用于推进已读。`body` 保留原始 JSON，`parsedBody` 为已投影内容，未知类型保留 raw，撤回后无正文。轻量发送回执不一定是完整消息。语音时长统一读 `durationMs`，旧的 `durationMS` 仅作展示兼容。
- 所有内置 Web Host 通过同一语音通道注入机制校验 Cookie 身份。离线和关闭立即停止旧流；只有排队的 PCM 会复制，正常发送不增加一次复制。
- `avatars.acquire(kind,id)`、`attachments.acquire(ref)`、`stickers.acquireImage(id)` 共享 `ResourceHandle` 契约。无头像时返回 null。每个句柄都应在 finally 中等待 release，重复释放安全。缓存清理跳过在用头像，刷新时旧版保留至最后一个句柄归还，失去权限可提前失效。`avatars.get` 仅用于非持有型读取。
- 作用域偏好使用 `app`、`server(id)`、`account(key)`。旧字符串接口和浏览器同步接口不得访问 `magicchat:preferences:` 保留前缀。不把访问凭据存入偏好。
- SQLite 仍为 v7，无需清库。新指令依赖配套内核，需同时升级 JS、WASM、Worker 和移动端原生包。`npm run check:consumer` 编译 0.19～0.23 的调用样例，并校验新签名。

### 从 0.21.0 升级

沿用 SQLite v7，升级不清理当前 SDK 数据。Web 必须一起发布 JS、Worker、WASM 和 portable 子目录；移动端重新执行配套原生包准备与构建。手写完整 Client 需补充 `speech`，消息类型穷举分支需覆盖新的正文类型。`npm run check:consumer` 编译 0.19～0.22 调用示例。

1. **消息正文**：`readConfirmedBody(raw)` 校验已确认消息并投影文本、Markdown、链接、卡片、投票、图表、媒体、表情、合并转发和系统事件。合并转发最多 5 层、总计 50 个叶子；不支持表情的展示端可传 `{stickers:false}`，无法完整解析时返回 undefined。`readMessageBody(raw)` 还支持未确认的附件和实体名片，未知格式返回 unknown 与原文。链接的打开权限仍由平台校验。
2. **转写**：Web 使用 `createWebRuntime(...).createClient(...)`，原生和桌面使用账号管理器返回的 Client。先检查 `client.speech.available`，再用 `create({onTranscript,onCompleted,onError})` 创建单次流。等待 connect 后按序 sendAudio（16 kHz 单声道 PCM16，单帧最多 64 KiB），结束调用 commit 一次，取消调用 close。离线和账号关闭使旧流失效。连接和提交超时分别为 10 秒和 15 秒，不重传已发送音频。桌面独立连接复用账号 Worker 的认证；移动端由原生桥提供传输，无桥时不降级到页面 WebSocket。
3. **偏好**：`createPreferences(storage)` 接受 getItem、setItem、removeItem。Web 与桌面分别有 `createWebPreferences()`、`createDesktopPreferences(directory)`。每个应用创建一个实例，使用 app、server(serverId)、account(accountKey) 的 get/set/remove，值为 JSON，缺失返回 undefined，同一键的操作按调用顺序执行。strings 只用于已经发布的字符串键，Web sync 用于首屏主题等同步偏好。不得在此保存凭据、草稿或附件。
4. **Electron 验证**：在安装了同仓 Desktop 的 Electron 和 ws 后执行 `npm run test:electron`。此命令将本地发行包解压至独立资源目录，在 Electron 内置 Node 中启动 Worker，验证 SQLite、WASM 和偏好读写，不覆盖图形进程或安装程序验收。正式打包需保留 SDK 目录结构，Worker 能解析 ws。

### 从 0.20.0 升级

本次沿用 SQLite v7，不清空已接入 SDK 的账号数据。JS、Worker、WASM 及 Android/iOS 原生宿主必须配套升级，不能只替换移动端 JS。旧的 `attachments.acquire(fileId)` 仍可用，手写完整 Client 的实现需要补齐新接口。

- 消息的 `attachmentRef` 可为 `{type:'pending', localId}` 或 `{type:'remote', fileId}`。传给 `attachments.acquire(ref)` 取得短期句柄，使用后在 finally 中等待 release。暂存预览只读当前账号本地副本，确认后改用正式引用。不要跨实例复用 localId 或保存 URI；图片可能被服务端转码。
- `await client.drafts.open(conversationId)` 取得同一 Client 内共享的编辑会话，支持 current、watch、update、flush、send、close。update(null) 表示清空。flush 等待当前写入，保存失败时保留未提交状态；切账号或退出前等待编辑器 close 或 drafts.flushAll。存储失败重试只针对草稿写入，不重放消息。
- 自有编辑器使用 `drafts.saveVersion(id, body)` 取得 revision，传给 `messages.send({conversationId:id, body:message, consumeDraft:{revision}})`。受理与按版本清除在同一事务中完成。返回 draftConsumed=false 表示新草稿未被消费，不表示发送失败。不要再无条件清空；结果不明时先核对发送队列。不要对同一会话混用编辑器和直接写入。
- 仅在 Electron 主进程使用 `@magicchat/client-sdk/desktop` 的 `desktopResources.openStream(handle, {start,end,signal})` 和 `exportTo(handle, absolutePath)`。范围为包含末字节的区间。读完再归还句柄；取消、释放或账号关闭都会中断读取。导出只使用系统保存对话框批准的位置，目标必须不存在，目标文件系统须支持硬链接。不可将路径、原始句柄或任意文件访问能力交给渲染进程。

### 从 0.19.0 升级

- 先部署支持表情接口的服务端。SQLite 由 v5 或 v6 原地升级到 v7，不能再用旧内核打开该账号库。不得只热更新移动端 JS。
- `Client` 新增 `stickers`、`messages.sendSticker` 和 `storage.clearCache`；手写完整 Client 或存储统计模拟对象需要补全新增字段。使用 `readMessageBody` 和事件的穷举分支需处理 `sticker`、`stickers.changed`、`stickers.error`。旧版完整声明和新版不双向兼容。
- 运行 `npm run check:consumer` 分别编译 0.19 和 0.20 调用示例。严格的 `check:api` 对比 0.19 基线时仍会报告上述类型变化。

### 从 0.18.0 升级（2026-12-17）

```ts
import { readMessageBody } from '@magicchat/client-sdk'

const message = await client.messages.get(messageId)
const body = readMessageBody(message?.body)
if (body?.type === 'text') console.log(body.content)
await client.messages.react({ conversationId, messageId, text: '赞', reacted: true })
await client.sync({ conversationIds: [conversationId] })

const file = await client.attachments.acquire(fileId)
try {
  await showUntilClosed(file.localUri) // 等平台结束使用后再释放
} finally {
  await file.release()
}
```

- **类型与迁移。** 原始 `body` 和协议字段继续保留。`readMessageBody` 返回已知类型的业务字段，缺失时返回 undefined，未知或无法解析的正文保存在 `{ type: 'unknown', raw }`。附件待发时可能还没有 fileId。消息增加 `conversationId`、`clientMessageId`，会话 `confirmedReadSeq` 表示服务端已确认位置，`lastReadSeq` 包含本地待提交位置。`react` 和 `vote` 支持对象及原位置参数。通用语音发送必须传 durationMs；会话 get 不再声明从未生效的 full 参数。
- **旧实现需要迁移。** 手写完整 Client 的模拟对象需要补齐新增方法、字段和参数形式；建议只模拟实际使用的接口子集。`npm run check:api -- artifacts/magicchat-client-sdk-0.18.0.tgz` 将报告旧实现不满足新 Client 的反向检查；旧调用样例仍可编译。新用法及预期类型错误见 `tests/api/0.19.mts`，执行 `npm run check:consumer`。
- **发送。** 以 `message.send_status_changed` 的 `conversationId / localId / clientMessageId / status / messageId? / errorInfo?` 为准，勿依赖回执附带正文。旧字段保留。历史起点收缩后，迟到的成功回执仅结束对应任务，不重新写入不可见消息。`SDKError` 增加 category、retryable、outcome。`not_started` 表示通道发出前拒绝；`unknown` 不证明写入失败。取消等待后先检查原任务和状态事件，retryable 仅描述故障是否可能恢复，不表示可以重新发送。
- **附件。** acquire 和对应句柄的 release 配对，重复释放同一句柄不会减少别人的引用。旧版 retain 配合 release(fileId) 仍可用。watch 返回初始快照和后续变化，可选第三个错误回调；旧 subscribe 保留初始快照语义，download 是 get 的兼容别名。取消等待者不取消共享下载。授权失效时即使持有句柄也可能被清理。
- **同步。** `sync({ conversationIds: [] })` 直接返回空失败列表，不联网。`sync()` 和旧 `sync([])` 仍进行全量状态校准。批量状态查询拆分重查延期项，单条仍延期时报告 deferred，待下次校准。回应人员资料补全期间授权代次变化会报 stale_response。桌面切换前若旧账号资料持续无法保存，旧实例保持可用，恢复存储后可重试。

### 从 0.17.0 升级

- **权限与历史。** 前台查询、后台补拉、定位和事件回查收到 `conversation_unavailable` 都会清理该会话及关联话题。状态批次中其他项延期时，已确认的撤权仍生效，调用可能返回 `deferred`。只通过定位或历史翻页缓存的消息也参与普通 `sync()`；旧库无需清空。离线期间错过的撤回仍需联网校准，超出服务端事件保留期的记录不能保证回放。
- **受理与投递。** 如果等待或暂存期间会话失权，旧请求会以 `conversation_unavailable` 拒绝，即使随后重新加入也要由用户重新发起。已经交给网络的写操作不能撤销。确认后的附件只由第一次合并成功的路径收尾；实时回显、同步和 HTTP 回执不会重复转正。
- **本地故障。** 待发队列读取、回执确认和失败状态落库遇到 `storage`，分别等待 250、500、1000 毫秒重试本地操作，不重新发出已获回执的请求。仍失败时通过 `outbox.failed` 上报，保留库中任务。先恢复存储，再重连或重启，由 SDK 使用原键恢复；不要手工再发一条。首次受理写入失败仍直接拒绝当前调用。
- **订阅和账号。** 订阅查询的回调异常不再阻断后续重读。桌面切换时，先用目标账号的同一套传输验证身份，验证失败不关闭原账号；原实例关闭后才恢复目标账号的实时连接、已读和发送队列。离线恢复不验证远端身份，也不联网。

### 从 0.16.0 升级

- 网络状态上报改为幂等。原先用重复 `setOnline(true)` 强制重连的地方，改用 `await client.reconnect()`。离线调用返回 `offline`，不改变网络开关；成功返回仅表示已受理，连接就绪仍以 `connection.changed` 的 `ready` 为准。
- 命令参数只接收普通 JSON 数据，文件和 Blob 仍走原有上传接口。循环引用、BigInt、非有限数字、不可编码文本或超过 32 层的参数以 `invalid_arguments` 拒绝，不中断当前账号。可选字段可省略。序号超出安全整数范围仍按 `unsafe_integer` 处理。
- 订阅事件按 `event.name` 区分数据类型。直接访问所有事件的任意字段不再安全；自定义 Host 的通用 `Frame.args` 和 `Frame.value` 改为 `unknown`，读取前要判断类型。没有改动事件名称或线上数据格式。
- 离线或资料命中时只计算一次会话顺序。订阅会跳过当前结果不依赖的资料变化；资料不完整时保守重读。等待联网加载后仍重新检查可见性和顺序。

```typescript
const unsubscribe = client.subscribe(event => {
  if (event.name === 'read.confirmed') {
    const { conversationId, upToSeq } = event.data
    // 在该分支中 upToSeq 是 number。
  }
})
```

### 从 0.13.0 迁移（有接口变化）

- 移除 `ConversationQuery.selectedConversationId`。会话列表和订阅不再按选中状态、活跃时间、归档或参与情况筛掉话题。默认仍排除隐藏会话，保留父子顺序和未读规则。显示哪些话题、何时折叠由平台决定。
- 移除 `notifications.setActiveConversation`。前台也会收到符合业务条件的通知事件，平台在弹出前自行核对账号、窗口焦点和当前会话。关闭页面时显式停止输入，不依赖通知模块联动。
- `typing.start(conversationId, status)` 新增必填状态文本。相同状态复用续报，更换文本立即更新，无内置文案。
- `Conversation.entityProfile`、`lastMessage.senderProfile`、表情人员的 `profile` 和通知事件的 `senderProfile` 提供关联实体的 `id / type / name / nickname / avatar`，不含邮箱、电话或群名单。未取得资料时字段可缺省，通知中为 `null`。话题关联父会话实体，话题标题独立。会话原有名称、头像和消息署名优先保留，缺失时可从资料补全。`sort: 'name'` 按原始名称排序。平台自行决定如何展示姓名、昵称和头像。默认通知的 `sender` 文案、摘要及 @ 提及格式不变。

### 服务器与登录（0.9.0）

三个平台分别从 `/desktop`、`/web`、`/mobile` 导入 `createAuth`。服务器 ID 由宿主稳定提供，地址使用 HTTPS；JS 入口只允许本机回环地址使用 HTTP 调试。Web 限同源。登录方式可从 `getInfo()` 获取，最终权限由服务端判断。

```typescript
import { createAuth, createAccountManager } from '@magicchat/client-sdk/desktop'

const server = { serverId, serverUrl }
const auth = createAuth(server)
const info = await auth.getInfo()
// 仅在用户主动请求时调用。邮箱验证码为 8 位字符串，不能转成数字。
if (info.emailCodeLoginEnabled) {
  const { expiresInSeconds, retryAfterSeconds } = await auth.requestEmailCode(email)
}

// 在 Electron 主进程运行。safeStorage 由应用提供，不能从渲染进程传入。
const accounts = createAccountManager({ directory: dataDirectory, safeStorage })
const { account, client } = await accounts.login({ ...server, email, code })
// 密码方式改为 accounts.login({ ...server, email, password })。
const me = await client.account.getMe()
const saved = await accounts.list()
await accounts.close() // 等待在途凭据保存，关闭实例但保留登录
const restored = await accounts.restore(account.key, { online: false })
await restored.client.setOnline(true)
```

- Desktop 和 Mobile 账号管理器各自只持有一个活动实例。`current()` 返回 `{ account, client }` 或 `null`；`list()` 返回按最近使用时间排序的账号摘要，不返回令牌。`restore()` 未传键时选最近账号；切换后以 `switchTo(key, options?)` 的返回值为准。同一有效账号可复用实例。管理器返回的实例已经 `start()`，不要再次启动。
- **托管生命周期。** 优先使用 `accounts.close()` 和 `accounts.logout()`。直接调用托管 Client 的同名方法也会同步停用该实例，管理器等待释放完成才允许交接。旧 Client 不能作用于重新打开的同一账号。自行 `createClient` 的实例仍由调用者负责关闭。`current() === null` 只表示没有可用实例，不代表宿主已释放，切换和退出仍须等待 Promise。
- **终止与恢复。** 收到 `auth.expired`（含身份错配）时旧实例已不再是当前实例，失效登录被清除，重新登录后仍可使用原账号的本地数据。引擎终止、无法安全隔离历史或撤权标记写入失败时停用实例，保留登录和聊天库，应用应撤下旧页面并按故障类型复核后再恢复。普通离线、临时网络错误或局部同步失败不会自动退出。不能确认宿主关闭时报告 `sdk_close_unconfirmed`，该管理器不再允许启动或切换账号；完全关闭并重启应用后再试。
- 账号键绑定服务器 ID、规范化 URL 和用户 ID。主进程用宿主 `safeStorage` 加密整份记录，保存到 `sessions/<key>.session`，只写密文临时文件再原子替换。不保存密码和验证码。安全存储不可用或 Linux 为 `basic_text` 时拒绝保存，不降级为明文。Node 自定义适配须提供等价系统密钥保护。
- `accounts.logout()` 请求撤销当前原生会话并清理本机登录记录；离线时清理本机记录后仍报告 `offline`，不代表远端已撤销。`accounts.remove(key)` 仅移除本机记录，不请求远端。两者都不删除聊天数据库和草稿。
- 支持该能力的移动端桥接还提供 `accounts.logoutSaved(key, lastUsedAt)`，仅用于非活动账号。使用所选记录的键与版本，在账号锁内复核后经原生传输登出，不激活该账号。返回 `false` 表示仅确认本地移除，远端结果未知；若目标已变更或本地清理不能确认则拒绝。旧桥不提供此入口，不得默认为本地移除。
- 第三方登录用 `accounts.loginWithThirdParty(server, providerKey, open)` 或 `auth.loginWithThirdParty(providerKey, open)`。SDK 校验提供方及最终回跳地址；宿主的 `open({ startUrl, callbackUrl, signal })` 在安全窗口中打开授权地址，等待真实回跳，支持取消和五分钟超时。原生端使用隔离的临时 Cookie 会话，先清旧 Cookie，核对来源和回跳路径，返回 `{ callbackUrl, token }`（临时用户会话），最后清除临时 Cookie。不要把令牌放入 URL、日志或渲染层；SDK 负责交换原生凭据并校验本人身份。Web 只返回 `{ callbackUrl }`，不读取 HttpOnly Cookie。
- `auth.login({email, password})` 或 `auth.login({email, code})` 只登录，不创建客户端。原生应用优先使用各自平台的 `createAccountManager`，桌面端与移动端共享账号切换规则，不共享存储实现。Web 返回身份，不返回令牌，已有 Cookie 可用 `auth.restore()`，同源只允许一个活动身份。
- JS 认证错误可读取 `code`，如 `rate_limited`、`cancelled`、`account_mismatch`，限流时可能带 `retryAfterSeconds`。原生登录错误可通过可选的 `loginStage` 区分登录请求（`request`）、未收到原生会话（`missing_session`）、会话校验（`session`）和本人身份复核（`identity`）。不要自动重放验证码登录。`client.account.getMe()` 返回当前用户的 ID、姓名、昵称、邮箱、手机号和头像。

### 应用层与当前账号的授权传输

应用自己维护接口、模型、权限快照和缓存。Web 使用同源 Cookie；移动端由可信原生桥选择只读操作，见 `Engine.readApplicationJSON`。不要为应用另起一套令牌刷新、注销或聊天连接。切换账号后释放旧订阅，不能把旧实例的请求转交新账号。

Desktop 仅在可信 Main 创建账号管理器时注册 `applicationRoute(operation)`。回调须列举允许的方法、路径和参数，并校验输入后返回 `{method, path, query?, body?}`；`query` 是未经预编码的字符串键值对数组，可保留重复键。`manager.requestApplicationJSON(client, operation, signal?)` 返回原始响应字符串，由应用校验信封和字段。此方法不在 IM Client 上，不能透传给 Renderer。未注册或启用 `requireEmptyQueue` 时禁用。

每次调用都绑定当前 Client 和联网周期。专用端口只复用账号 Worker 的同源授权传输、身份核对、凭据轮换和失效通知，不进入聊天调度、缓存或发件箱。不接受任意主机、请求头、登录或消息发送。取消、断网或关窗不等于回滚；写入回执不明须先查询，不可自动重放。

### IM 与账号的受限 JSON 请求

```typescript
const status = await client.request({ method: 'GET', path: '/push/status' })
```

`client.request<T>(input, options?)` 只返回成功响应的 `data`，保留服务端字段名。`T` 是调用者提供的类型，不替代业务字段校验。`path` 相对于 `/api/client`，ID 段必须为 UUID。禁止绝对地址、内嵌查询串、路径转义、自定义请求头和上传参数。方法和路径同时匹配才会发出，其他请求返回 `request_not_allowed`。

| 路径 | 允许的方法 |
|---|---|
| `/push/preferences`、`/push/status` | 偏好 GET、PUT；状态仅 GET |
| `/push/grants`、`/push/grants/:installationId/revoke` | 私服注册 PUT、撤销 POST，安装实例 ID 为 UUID |
| `/push/routes/resolve` | POST，解析通知目标 |
| `/blocked-users/:userId`、`/conversations/:id/reports` | 屏蔽状态 GET、屏蔽 PUT、取消 DELETE；举报 POST |
| `/me/deactivation/code`、`/me/deactivation` | 均为 POST；请求验证码时省略 body，确认时仅传 `{ code: "八位数字" }`。错误验证码返回 `invalid_code`，不刷新会话 |

- 不接受 `query`。写入正文用普通 JSON 对象，不传文件、循环引用或深度超过 32 的结构。
- 复用当前账号的优先级调度、身份检查和凭据轮换，不写 IM 数据库，不排队离线重放。离线报 `offline`；并发 401 共享刷新，刷新后每个请求至多重试一次。`signal` 取消等待并不撤销已经发出的写入。网络失败、取消或关闭时若提交结果不确定，先查询业务状态，不要直接重复创建。
- 开始 `close()` 或 `logout()` 即停止接收业务调用，未完成的等待者收到 `closed`。登录失效发出 `auth.expired`，旧实例后续请求返回 `unauthorized`。登录和直接恢复都只接受 HTTPS，回环地址可使用 HTTP 调试。
- 这里只是当前账号的传输入口。推送授权必须使用对应账号的 Client，不能把其他账号的撤销操作转到当前账号。公共推送网关独立接入；前后台由设备生命周期上报。账号注销成功后由宿主移除对应本机账号并清理业务状态。不要在日志或离线队列中记录推送授权、路由令牌和验证码。
- 媒体上传、应用密钥、IM 消息和登录凭据操作不能经此入口调用。跨进程接入时仍要在宿主校验来源和账号，只开放页面实际需要的业务动作。

### 创建者应用管理（0.15.0）

`client.apps` 只管理当前账号创建的应用。全部操作需要联网，权限由服务端确认。普通应用资料和聊天入口仍用 `client.contacts`，授权使用某个应用不代表可以管理它。不要通过通用 `client.request` 访问应用管理路由。

```typescript
const owned = await client.apps.listOwned() // 包含已停用项，不返回密钥
const created = await client.apps.create({
  name: '项目助手', visibility: 'restricted', userIds: [memberId],
})
const appId = created.app.id
const detail = await client.apps.get(appId) // 管理详情，不返回密钥
const result = await client.apps.update(appId, { description: '项目进展提醒' })
// 仅在创建者明确查看接入凭据时调用，不记录或持久化返回值。
const credentials = await client.apps.getCredentials(appId)
```

| 接口 | 语义和返回值 |
|---|---|
| `listOwned()`、`get(appId)` | 创建者列表或单项 `ManagedApp`，含 `userIds`、`visibility`、`enabled`、`connectionStatus` 及 RFC3339 时间字段 `createdAt / updatedAt` |
| `create(input)`、`regenerateSecret(appId)` | 返回 `{ app, connectionSecret, syncPending }`。重置会使旧密钥失效并关闭应用的原连接 |
| `getCredentials(appId)` | 返回 `{ app, connectionSecret }`，用于显式查看或写请求结果不确定后的核对 |
| `update(appId, patch)`、`setEnabled(appId, enabled)`、`uploadAvatar(appId, { source })` | 返回 `{ app, syncPending }`。头像由平台准备 256×256 WebP，最大 1 MiB，来源与本人头像相同 |
| `delete(appId)` | 删除远端应用，返回 `{ id, syncPending }`。需要确认时由平台在调用前完成 |

- 名称去除首尾空白后 1～120 个 Unicode 码点，描述最多 2000 个。可见范围为 `creator`（创建默认值）、`public`、`restricted`。受限授权名单最多传 500 个用户 ID，去重且排除本人。部分修改不传 `userIds` 表示不主动替换名单，传空数组表示清空；改为非受限范围由服务端清除授权名单。
- 管理列表、密钥、授权用户名单和连接状态不保存到业务库。写操作成功后只更新普通应用资料及已初始化的通讯录；停用或删除时移除对应目录项。不会隐式请求全量通讯录。`app.changed` 仅携带 `appId / operation / syncPending`。
- `syncPending: true` 表示远端已成功、本地校准失败。可用 `contacts.getApp(appId, { refresh: true })` 或在用户主动刷新目录时重新校准，不要重发写命令。发生网络中断或取消时也不能假定写入失败，尤其是创建与重置密钥应先核对结果。密钥不要写入日志、订阅、通用状态缓存或页面 URL。

### 个人资料与头像缓存（0.10.0）

```typescript
const updated = await client.account.updateProfile({
  nickname: '小张',
  avatar: '/assets/avatars/builtin/07.webp',
})
// 上传自定义头像时：桌面和原生传本地路径或 URI，Web 传 File / Blob。
const me = await client.account.uploadAvatar({ source: webpFile })
const photo = await client.avatars.get('user', me.id)
const groupPhoto = await client.avatars.get('group', groupId, { cacheOnly: true })
const appPhoto = await client.avatars.get('app', appId, { refresh: true })
const usage = await client.avatars.getUsage()
```

- 修改时至少传一个字段。昵称去除首尾空白后最多 256 个字符；内置头像路径为 `/assets/avatars/builtin/01.webp` 至 `64.webp`。自定义头像由宿主裁剪为 256×256 WebP，最大 1 MiB；服务端验证实际格式和尺寸。操作须联网，禁止编辑时原样报告 `nickname_editing_disabled`。返回值是服务端确认的本人资料，成功后更新联系人快照并发出 `account.changed`。桌面账号管理器同步更新加密摘要，重新读取 `current()` 或 `list()` 可见。若远端成功后本地资料写入失败，会发出 `sync.failed`；不要因此重复上传。
- `avatars.get(kind, id)` 按当前账号和实体资料中的头像地址获取文件，不接受调用方指定下载 URL。成功返回 `{ kind, id, localUri, contentType, sizeBytes }`。无头像返回 `null`；`cacheOnly: true` 只读本地，未缓存返回 `null`。离线有缓存时可用，普通请求离线未命中报 `offline`。`refresh: true` 在线时重新校准来源并下载。群无自定义头像时由宿主决定是否组合成员头像，SDK 不绘图。
- 同一实体的并发请求共享下载，来源变化或失权时旧文件失效，旧下载不能覆盖新图。`avatar.changed` 通知对应的 `kind` 和 `id`。缓存命中时检查存在性和大小，超过 24 小时联网时重新获取。Web 的 Blob URL 只在当前实例和缓存有效期内使用，不要持久化本地 URI。
- 仅访问公开资源，不附带 Cookie 或 Bearer，不跟随重定向。生产环境使用 HTTPS；跨域 Web 资源须允许 CORS。单张头像下载上限 10 MiB，静态 SVG 另限 256 KiB，响应须声明受支持的图片类型，返回和缓存的 `contentType` 按文件内容识别，允许支持的类型之间错标（如声明为 PNG 的 GIF），不接受 HTML。每账号最多 1024 项和 64 MiB，按缓存写入时间淘汰。`avatars.remove(kind, id)` 移除单项，`avatars.clearCache()` 清理头像；不会清理聊天附件或更改服务端头像。
- PNG、JPEG、WebP、GIF、AVIF 以文件头识别。静态 SVG 仅支持受限的 UTF-8 图形子集（最多 256 KiB、2048 个节点、32 层）；提交前校验完整临时文件，不接收脚本、外部引用、实体、动画、嵌入图片和样式表。自定义文件宿主需通过 `avatarPart` 提供下载临时文件的 Blob 才能支持 SVG。
- Android 和带 SDWebImageWebPCoder 的 iOS 宿主仅在首次下载或重新获取时尝试将大静态头像缩到最长边 256 px，并以质量 85 编码 WebP。压缩失败或未变小时沿用原件，不改变头像来源、版本和账户隔离策略。返回的格式与大小反映实际缓存文件。动图和 SVG 不转码；不改变 Web 和桌面宿主的缓存行为。

### 表情目录、图片与消息（SQLite v7）

本节对应当前源码，旧版 0.19.0 发行包不含这些接口。升级时请同时更新 JS、Worker、WASM 和配套宿主。v7 将表情目录、元数据与缓存索引分开存储，原有 v6 原图文件和已保存的收藏顺序保持不变。

```ts
const stop = client.stickers.watch(renderList, onError) // 先返回本地快照，再响应本地变更
const list = await client.stickers.list()
if (!list.initialized) await client.stickers.refresh() // 由应用决定何时刷新

const info = await client.stickers.get(stickerId)
const cached = await client.stickers.getImage(info.id, { cacheOnly: true }) // 未缓存时为 null
const held = await client.stickers.acquireImage(info.id, { variant: 'thumbnail' })
try {
  await displayUntilUnmounted(held.localUri)
} finally {
  await held.release()
}
const pending = await client.messages.sendSticker({ conversationId, stickerId, replyToMessageId })
stop()
```

- 只有 `refresh()` 请求整个目录。`list()` 和 `watch()` 不联网，`initialized` 表示至少一次成功的全量刷新，未刷新时也可有本地新增的个人表情。刷新失败保留旧快照。其他设备的修改在下次主动刷新后可见。
- `builtinItems` 和 `items` 均为有序的 `{id, name, url, thumbnailUrl?}` 列表。缩略图地址由服务端的 `thumbnail_url` 映射，不要自行拼地址或枚举编号。`get(id)` 只在没有元数据时查详情。
- `getImage(id, options?)` 和 `acquireImage(id, options?)` 默认取原图，选择面板用 `{ variant: 'thumbnail' }`，聊天消息和悬停播放用 `{ variant: 'original' }`。相同地址只缓存一份。持续显示用独立句柄，释放后不要复用旧 URI。两个版本共享四个下载名额和 256 MiB 配额。
- 已有独立缩略图地址但离线未命中或下载失败时，普通缩略图请求可借用本地原图，返回 `originalFallback: true`；不会为此下载原图。显式 `cacheOnly` 查询仍只检查指定版本。遇到借用原图或旧目录没有缩略图地址时，面板应静态绘制封面，不直接播放原图。
- `add(id)` 收藏已有表情；`upload({ name, source })` 上传并收藏新表情。Web 使用 File/Blob，桌面和原生使用本地路径或 URI。服务端校验用户上传的 WebP：不超过 512 KiB、宽高分别不超过 512px，动画各帧面积之和不超过 33,554,432。SDK 不按文件大小拦截表情上传或下载，内置原图可以超过 512 KiB。名称去除首尾空白后为 1～32 个字符。上传成功直接复用暂存文件。`remove(id)` 只取消收藏，不删除图片或历史消息。
- 以上写操作要求在线。添加与上传返回 `{sticker, syncPending}`，删除返回 `{syncPending}`。若 `syncPending` 为真，服务端已成功、本地未同步，应主动刷新；上传结果未知时先核对列表，不自动重传。`stickers.changed` 表示本地列表变化，`stickers.error` 报告缓存或本地同步异常。
- 表情消息沿用普通消息队列和重试机制，`readMessageBody` 投影为 `{type: 'sticker', stickerId}`。发送和同步不会查询表情详情或加载图片，不计入聊天附件。
- `stickers.getUsage()` 查询本地表情文件占用，`stickers.clearCache()` 仅清理未持有的空闲图片。按账号隔离，256 MiB 软上限触发按写入顺序清理，命中不更新时间，不做定期刷新。

- 公开图片跨域访问时，存储桶或 CDN 必须允许 Web 应用来源的 CORS GET。下载返回 401、403、404 或 410 时，SDK 只重查一次当前表情详情，且仅在地址改变时重试一次。不刷新目录，不附带登录凭据。切到离线会取消在途下载，已缓存图片仍可读。
- 上传没有幂等键。若上传错误的 `outcome` 为 `unknown`，`retryable` 为 `false`；请先核对列表，不要仅按通用网络错误码重传。重复收藏不改变顺序，名称或地址变化仍通知订阅者。清理图片失败时保留索引，可在恢复后重试。

### 桌面端或 Node.js：自行管理凭据

以下示例使用原生登录。生产环境请使用 HTTPS。凭据从宿主安全存储读取，不能存入业务 SQLite、日志或 URL。

```typescript
import { createClient } from '@magicchat/client-sdk'
import { desktopHost, login } from '@magicchat/client-sdk/desktop'

const { session, ...target } = await login({ serverUrl, serverId, email, password })
const client = await createClient({
  ...target,
  host: desktopHost({
    directory: dataDirectory,
    session,
    onSession: updated => saveOrClearSessionInKeychain(updated),
  }),
})
const stop = client.subscribe(event => {
  if (event.name === 'auth.expired') requireNewLogin()
})
try {
  await client.start()
  const { failed } = await client.sync()
  if (failed.length) reportFailedConversations(failed)
  const conversations = await client.conversations.list({ limit: 30 })
  if (conversations[0]) {
    const page = await client.messages.list({ conversationId: conversations[0].id, limit: 30 })
    consume(page)
  }
} finally {
  stop()
  await client.close()
}
```

示例中的地址、凭据、数据目录及回调由集成方提供。首次登录后需自行安全保存 `session`，`onSession` 仅用于后续更新或清除，可以返回 Promise；必须在安全写入完成后才返回，不要在此回调里等待客户端关闭。原生会话在请求或重连时检查到期时间，剩余不超过五分钟时提前刷新；并发 401 共享一次轮换。需要离线恢复时直接传入已保存的目标身份和凭据，并在配置中指定 `online: false`；恢复网络后调用 `setOnline(true)`。

### 浏览器

聊天主窗口可用 `runtime = createWebRuntime(server, workerURL)`，在 `runtime.auth.restore()` 后把返回的 `userId` 传给 `await runtime.createClient(userId, { online: navigator.onLine })`，再调用 `await client.start()`。这个入口在基础 Client 上增加两项 Web 能力，不改变其他平台的 Client 接口：

- `client.speech.create({ onTranscript, onCompleted, onError })` 创建单次转写流。等待 `connect()` 成功后用 `sendAudio(pcm)` 发送 16 kHz 单声道 PCM16 的 ArrayBuffer，结束时 `commit()` 一次，取消时 `close()`。SDK 在独立 WebSocket 握手前后复核 Cookie 身份；离线、身份失效、登出或关闭实例会停止转写，不重传录音。
- Web 使用 `client.drafts.restore(normalize, maxAgeMs)` 批量恢复摘要，normalize 返回带毫秒时间戳 updatedAt 的对象或 null。通过编辑会话的 `update(body)` 暂存、`update(null)` 清除。宿主观察同一会话的未确认变更并在隐藏或退出时同步备份，浏览器禁用存储或强制杀进程时无法保证恢复。

不需要上述能力也可以直接使用基础 Client：

```typescript
import { createClient } from '@magicchat/client-sdk'
import { login, webHost } from '@magicchat/client-sdk/web'

const target = await login({ serverUrl: location.origin, serverId, email, password })
const client = await createClient({ ...target, host: webHost() })
await client.start()
```

若应用打包器不会原样保留 Worker 的依赖，复制发行包的整个 `dist/` 到同源静态目录，并给 `webHost` 传入该目录下 `hosts/web-worker.js` 的 URL。不要只复制入口文件；`core.wasm`、`hosts/sqlite/` 和相关 JS 模块必须保留相对目录。服务端应以 `application/wasm` 返回 WASM。

同源 Cookie 只代表一个身份，所以同一浏览器来源只允许一个使用 Cookie 的 SDK Worker，会话存续期间其他标签页通过 SDK 重新登录或创建第二个实例将得到 `account_busy`。切换前先关闭旧实例。Web 请求前、返回后和 WS 握手时检查 `/me` 身份；不匹配时丢弃结果，停止联网并通知 `auth.expired`。这无法撤回外部页面绕过 SDK 切换 Cookie 时服务端已接受的写入。桌面端用独立 SQLite 锁文件保护同一账号目录，进程退出后自动释放。

## 2. API 约定

### 只读运行状态、执行结果和标准字段

这组增量接口不改变原有成功返回值、消息状态、事件名、错误码和 `outcome` 的含义。不需要改业务页面或迁移数据库。请同时更新 JS、Worker、WASM 和嵌入内核的移动端库；手写完整 `Client` 的模拟对象需要补齐 `state`，仅模拟部分能力时建议使用 `Pick<Client, ...>`。

```ts
const initial = client.state.current()
const stop = client.state.subscribe(({ lifecycle, online, connection, lastFullSync }) => {
  // 立即收到当前快照；之后只在状态变化时收到新快照。
  if (lifecycle === 'active' && online && connection === 'ready') {
    // 实时就绪不等于数据已完成校准。
  }
})
stop()
```

- `current()` 是同步、不可变的只读快照，不触发网络或数据库操作。`lifecycle` 依次表示 `idle`、`starting`、`active`、`closing`、`closed`，认证失效或终止故障分别保留 `expired`、`failed`；终止后不再推送变化。切换账号使用新实例的状态。快照不代替关闭回执。
- `online` 表示当前实例是否允许联网，`connection` 是 `offline / connecting / ready / disconnected`。套接字临时断开时仍允许 HTTP，主动离线则立即停用。`lastFullSync` 只记录最近一次带 `scope: 'all'` 的完整报告：`null`（尚无）、`complete`（无失败项）、`partial`（有失败项）。不把局部补拉、登录或断线重连当作完成全量同步。
- 先部署支持 10 秒 Ping、30 秒 Pong 超时和 V2 `system.ping` 的服务端。桌面 25 秒收不到 Ping 或业务数据时终止连接；Web 空闲 10 秒发一次应用探测，15 秒无响应触发断线。Android 仅聊天连接使用 OkHttp 的 10 秒 Ping 间隔，下一周期未收到 Pong 则断开；iOS 使用 URLSession 主动探测。各宿主复用内核的重连和补同步，不以设备前台上报作为连接存活依据。
- `SDKError.outcome` 仍表示命令有没有交给内部通道。新增 `execution` 说明**这次调用失败时能确认什么**：`not_started` 尚未进入实际操作，`rejected` 有明确拒绝证据，`unknown` 无法确认。旧宿主没有传递证据、提交后取消等待、异常回执或多步骤已有副作用时保守处理。文本草稿只有在确认未受理时才直接恢复，回执丢失仍要核对。
- `SDKError.recovery` 只提供下一步建议，不自动执行：`none` 不直接重试，`retry` 故障解除后可重试，`retry_with_same_key` 使用原幂等键及相同操作参数（例如转发），`reconcile` 先核对原操作，`reauthenticate` 先重新认证。`retryable` 仍只描述故障的可恢复性。重新认证也不代表允许重放写入。消息发送成功仍只表示**本地受理**，最终投递看原有状态事件；已有本地任务应使用 `messages.retry(localId)`，不要再调一次 `send`。
- 会话查询和订阅新增 `historyVisibleFromSeq`、`lastEventSeq`、`lastMessageAt`、`lastMentionedSeq`、`lastChoiceSeq`、`topicName`。`lastReadSeq` 是本地有效位置（包括待上报和历史起点约束），`confirmedReadSeq` 只表示服务端已确认位置，不能互换。
- 完整消息提供 `senderId`、`senderType`、`senderName`、`replyToMessageId`、`createdAt`、`revoked` 和 `revokedAt`。时间投影为 Unix 毫秒；缺少服务端时间时为 `null`，本地受理时间仍读 `localCreatedAt`。未提供的可选身份字段不从其他账号或资料猜测。保留原始协议字段，轻量投递回执不承诺完整正文或消息属性。

### 基础调用

- `start()` 完成本地数据库初始化和状态恢复；不代表联网校准已经完成。`connection.changed` 的 `ready` 仅表示实时连接就绪。需要等待 HTTP 校准时，显式调用 `sync()`，检查返回的 `failed` 数组。
- `close()` 销毁本地实例，不注销账号。`logout()` 尝试撤销远端会话并关闭实例。二者均不主动删除用户草稿或整个数据库；宿主负责清除安全凭据及设备数据保留策略。
- `setOnline(false)` 暂停联网、断开 WS、清空在线状态；`setOnline(true)` 恢复连接和发送任务。网络可用和窗口处于前台是两个不同信号。网络已断时由服务端租约到期移除前台状态。
- 可选 `Options` 含 `priority: 'high' | 'normal' | 'low'` 和 `signal: AbortSignal`。取消只停止调用者等待，不能撤销已提交的写入，也不取消其他等待者的共享请求。
- 常规查询只需要一个异步调用。离线且未缓存返回 `offline`，不会用空历史冒充查询成功。错误通过 `SDKError.code` 区分，例如 `unauthorized`、`account_mismatch`、`conversation_unavailable`、`storage`、`cancelled`。
- 服务端原始字段沿用 `snake_case`；新代码优先使用 SDK 的 `camelCase` 领域字段。JSON 边界拒绝超出 JavaScript 安全整数范围的整数，避免进度悄悄失真。

| 功能 | 接口 | 说明 |
|---|---|---|
| 资料 | `contacts.getUser(id)`、`contacts.getUsers(ids)`；群组和应用同理 | 按输入顺序返回，服务端确认不可见返回 `null`。`refresh: true` 校准实体版本，`full: true` 取完整快照 |
| 在线状态 | `presence.get(kind, id)`、`presence.watch(kind, id, handler)` | `kind` 为 `user` 或 `app`，未知时 `online: null`。资料和列表不包含在线状态 |
| 会话 | `conversations.list`、`get`、`create`、`markRead`、`pin`、`mute`、`dismiss`、`restore` | 默认完整轻量数组；可选 offset、limit、includeHidden、parentId 和 refresh |
| 会话订阅 | `conversations.watch(query, handler, onError?)`、`getUnreadSummary()`、`watchUnreadSummary(handler, onError?)` | 先读初值，后续自动更新，返回取消函数 |
| 聊天记录 | `messages.list({conversationId, limit, beforeSeq?, afterSeq?, refresh?, localOnly?})` | 两个序号互斥，分别查严格早于或晚于该位置的记录。正序返回，带 hasMoreBefore、hasMoreAfter 和 gap。话题源消息单独返回 sourceMessage。localOnly 为 true 时仅读本地历史，不补拉消息；活动窗口中新显示的选择仍会后台校准。仅供 list，watch 自行管理刷新。 |
| 查询 | `messages.locate`、`search`、`listAttachments`、`listReactionUsers` | 定位可联网补齐；搜索与附件记录仅覆盖已同步内容；回应人员需联网 |
| 在线查询 | `messages.searchCloud`、`messages.listCloudAttachments` | 查询服务端可见的消息或文件记录，不要求本地已有历史 |
| 转发 | `messages.forward` | 逐条或合并，按目标返回 sent / failed；不进入离线发送队列 |
| 群操作 | `groups.join`、`leave`、`dissolve`、`rename`、`setAnnouncement`、`setVisibility`、`setAvatar`、`addMembers`、`removeMember`、`setMemberRole` | 均须在线。建群用 conversations.create，查询用 contacts，不另存一套群资料 |
| 本地定位 | `messages.get(id)`、`messages.pending()` | 按服务端消息 ID 查本地记录；查看最近 500 条未完成或失败的发送任务 |
| 本机删除 | `messages.deleteFailed({ conversationId, localId, clientMessageId })` | 仅删除本人尚未确认的终态失败记录及暂存附件；不是撤回，迟到的服务端确认仍可同步回来 |
| 旧图重试 | `messages.retryImage({ conversationId, localId, clientMessageId, source })` | 仅用于将失败图片的原件转换为合规 WebP 后原键重试，保留原件预览、引用和说明。转换副本会持久化，之后使用普通 retry 即可。 |
| 发送与互动 | `messages.send`、`retry(localId)`、`revoke`、`react`、`vote` | send 返回本地已提交的 pending 记录，不是服务端确认。其他互动需要联网 |
| 草稿 | `drafts.get`、`save(conversationId, body)`、`clear` | 草稿单独持久化，正文为 JSON 对象 |
| 话题 | `topics.list`、`get`、`create`、`participate`、`archive` | 列表和详情只读；参与、归档必须显式操作 |
| 同步 | `sync()`、`sync([conversationId])` | 全量状态校准只主动追赶已打开并建立进度的会话。可指定会话触发定向校准，不自动下载全部历史 |
| 订阅 | `subscribe`、`messages.subscribe`、`messages.watch` | 前两者只收变化；watch 先建立监听，再读取首个消息窗口，有并发变化时合并重读。均返回取消函数 |

`messages.watch` 自动管理 UI 选择观察。自行组合读取和订阅时，调用 `const window = messages.observeUIWindow(conversationId)`，通过 `window.list(query)`、`window.locate(query)` 读取各页，页面关闭或失焦时调用 `window()` 释放；再次展示时创建新句柄并重读展示页。同一会话的多个窗口分别使用各自句柄。

UI 选择先返回缓存状态并在后台校准，`uiChoice.status` 为 `loading` 时禁用提交，通过 `messages.changed` 通知重读。`localOnly` 不补拉历史；绑定活动窗口时，新显示的选择仍会后台校准，没有窗口绑定时不联网。普通查询不建立持续观察。

UI 消息记录完整保留服务器摘要，未知正文使用摘要回退；会话和通知预览独立截短。

UI 选择提交期间禁止改选和重复提交。首次明确拒绝后可重新选择；结果未知时 SDK 持久化原选项，仅允许重试同一答案，后续重试被拒绝仍须等待状态确认。

```typescript
const stop = client.messages.watch(
  { conversationId, limit: 30 },
  page => consume(page),
  error => report(error),
)
const pending = await client.messages.send({
  conversationId,
  body: { type: 'text', content: '你好' },
}, { priority: 'high' })
// 本地 stable ID 为 pending.localId。需要手动重试时传回同一 localId。
stop()
```

### 话题权限、云端搜索与历史文件（0.13.0）

```typescript
const topics = await client.topics.list({ parentId: conversationId, status: 'active', limit: 30 })
const first = topics.items[0]
if (first) {
  const detail = await client.topics.get(first.id)
  const { canParticipate, canArchive, parentConversation, sourceMessage } = detail
  // 是否已经参与看 detail.conversation.topic.participating，不要对 canParticipate 取反。
}
const hits = await client.messages.searchCloud({ keyword: '发布计划', conversationId })
const match = hits.items[0]?.message
if (match) {
  const context = await client.messages.locate({ conversationId: match.conversation_id, messageId: match.id })
}
const files = await client.messages.listCloudAttachments({ conversationId, limit: 20 })
if (files.nextCursor) {
  const more = await client.messages.listCloudAttachments({ conversationId, limit: 20, cursor: files.nextCursor })
}
```

这四个查询复用当前账号的认证、优先级和取消机制。离线返回 `offline`，不把本地命中或空列表冒充云端结果。请求期间权限或可见历史范围改变时，可能返回 `stale_response`；应重新确认当前账号和会话后再查询。服务端返回的时间字段保留 RFC3339 字符串。

- **话题**：`topics.list` 的 `parentId` 是父会话 ID，`status` 为 `all`（默认）、`active` 或 `archived`。`topics.get` 传话题自己的会话 ID，返回当前账号的权限、话题、父会话和源消息。查看不加入话题；归档权限不从角色推算。离线浏览已同步的话题仍用 `conversations.list({ parentId })`。
- **消息**：`searchCloud` 返回 `{ items }`，每项包含 `conversation` 和 `message`；摘要、发送人名称分别为 `message.summary`、`message.sender_name`。关键词去掉首尾空白后为 2～200 个 Unicode 字符；可选 `conversationId`、`senderId`、`from` 和 `to`。时间使用 RFC3339，最近一年由服务端时钟判断，按时间倒序最多 10 条，没有下一页。结果没有本地 `localId`，不写入聊天历史。原有 `messages.search` 仍在已同步历史里分页搜索。
- **文件**：`listCloudAttachments` 按消息序号倒序返回文件记录，不包含图片、视频和语音。用 `message_id` 定位原消息，用户选择打开时再用 `attachments.get(file_id)`。列表不下载文件，不保证文件仍可下载。查询本地已同步的多种媒体仍用 `messages.listAttachments`。
- **分页**：话题及云端文件列表均返回 `{ items, nextCursor }`，默认 50 条，每页 1～100 条。`nextCursor === null` 表示结束。下一页原样传回游标，切换会话或筛选条件后从第一页开始，不能混用本地游标。

### 输入状态、设备前台与消息提醒（0.14.0）

0.12.0 修复隐藏会话收到首条新消息时的漏提醒：先核对最新可见性和已读状态。已知隐藏会话校准失败时仍保存消息，但不发出内容提醒，后续补拉也不补发提醒。

```typescript
// 以下按生命周期分别调用。所有事件都绑定当前账号。
await client.device.setForeground(true)
const stopNotice = client.notifications.subscribe(event => {
  // 由平台判断当前账号、窗口焦点和页面，不把选中状态传给 SDK。
  if (!isViewingConversation(event.userId, event.conversationId)) showSystemNotification(event)
})
const stopStatus = client.typing.watch(conversationId, value => showStatus(value?.status ?? ''))
// 实时连接就绪、输入框有焦点且确实正在输入时启动，不传草稿内容。
await client.typing.start(conversationId, localizedTypingText)
// 失焦、草稿清空或离开会话时停止。
await client.typing.stop(conversationId)
await client.device.setForeground(false)
stopNotice(); stopStatus()
```

- `typing.start` 仅支持本地已知、允许发言的单聊和应用会话。平台传入状态文本，去掉首尾空白后须为 1～32 个 Unicode 码点，否则报 `invalid_status`。首次请求等待服务器确认，3 秒无匹配回执报 `timeout`。确认不代表对方在线。随后每 3 秒续发，显式停止、在另一会话启动状态、受理消息发送、转后台或断线后不继续发送，重连不补发。续报失败发出 `typing.failed`。`typing.get` / `watch` 返回对方状态、发送人和过期时间或 `null`；5 秒未续报、收到同一发送人的消息或断线时清除。状态不落库。
- `device.setForeground` 表示当前窗口或应用是否活跃，返回表示 SDK 已接收状态，不是 HTTP 确认。首次调用后，桌面、Android 和 iOS 仅在 WS 就绪且应用活跃时续报前台，每 15 秒一次，服务端租期 45 秒。前后台上报串行合并，失败用 `device.failed` 通知，下次心跳再试。退出前尽力释放，等待最多 1.5 秒。Web 只用于本地规则，不调用 `/push/presence`。
- `notifications.subscribe` 只接收通过业务筛选的实时新消息。补拉、已有消息、本人、系统、已撤回、已读及免打扰会话不触发。未知会话先确认权限；提及本人或所有人时 `mentioned` 为真，不绕过免打扰。摘要使用已有资料，不为通知批量联网查人。通知包含 `userId / conversationId / messageId / senderId / senderType / sender / senderProfile / summary / mentioned`。平台决定是否弹出通知，并处理权限、声音和锁屏隐私。`setEnabled(false)` 只关闭本实例的通知事件，不变更远端推送偏好。
- 自定义 JS 宿主需要提供 `Platform.sendSocket(raw)` 才能发送状态。自定义移动宿主在 `MobileRuntime.device` 指定 `android` 或 `ios`。未声明设备类型的宿主不发前台上报。

### 会话、历史与群操作（0.8.1）

会话列表和详情的 `lastMessage.summary` 使用当前账号已有资料将提及显示为 `@昵称`、`@应用名` 或 `@所有人`，再按 100 个字符截断。缺少资料时显示 `@用户` 或 `@应用`，不为摘要额外请求资料或历史消息。可选的 `lastMessage.mentionIds` 仅用于订阅相关资料变化，不作为未读提醒依据。此转换只影响预览，不改写消息正文。

```typescript
const rows = await client.conversations.list()
const unwatch = client.conversations.watch({}, onList, onError)
const stopUnread = client.conversations.watchUnreadSummary(onUnread, onError)
const receipt = await client.conversations.markRead(conversationId, upToSeq)
const next = await client.messages.list({ conversationId, afterSeq: upToSeq, limit: 30 })
const context = await client.messages.locate({ conversationId, messageId, before: 20, after: 20 })
const hit = context.messages[context.targetIndex]
const page = await client.messages.search({ keyword: '合同', limit: 20 })
const files = await client.messages.listAttachments({ conversationId, type: 'file', keyword: '合同' })
const who = await client.messages.listReactionUsers(conversationId, messageId, '赞')
const result = await client.messages.forward({
  clientForwardId, sourceConversationId: conversationId, messageIds: [messageId],
  targetConversationIds: [targetId], mode: 'separate',
})
await client.groups.addMembers(groupId, [{ type: 'user', id: userId }])
await client.groups.setMemberRole(groupId, { type: 'user', id: userId }, 'admin')
await client.groups.setAvatar(groupId, { source: webpFile })
unwatch(); stopUnread()
```

- 会话卡片的 `lastReadSeq` 是有效已读位置，`last_read_seq` 是服务端已确认位置。`markRead` 在**本地落盘**后返回 `{lastReadSeq, pending}`，不能把它当成服务器确认。多次已读取最大值，断线、重启后自动补交。旧请求失败不会取消更新的位置；当前请求被永久拒绝时清除该项并校准。确认和失败事件为 `read.confirmed`、`read.failed`。未读汇总 `total / unmuted / conversations / mentioned` 分别是总消息数、非免打扰消息数、未读会话数、存在未读提及的会话数。不包含隐藏、已归档或未参与的话题。
- 首次同步批量获取摘要，不推进历史进度。`profilePending` 表示关联资料尚未补齐；权限未知为 `null`。`createdAt` 为毫秒。`parentId` 查询本地已知话题。平台可以根据 `archived`、`participating`、`unreadCount` 和 `last_message_at` 筛选；SDK 不会因经过 30 分钟而重新发布列表。群基础资料不等于完整名单，首次读取详情或成员可能补查。
- `locate` 二选一传 `seq` 或 `messageId`。可取前 0–99 条、后 0–100 条。仅知 ID 且本地未命中时经 V2 定位。离线时只要已缓存目标消息，就返回已有上下文和 `targetIndex`；请求范围未完整覆盖时 `gap: true`。目标缺失仍报错。`search` 省略会话 ID 即跨会话查询；`listAttachments` 必须指定会话，默认查文件，可选 image、video、voice。按返回的 `nextCursor` 续查，`null` 为末页。文本匹配支持中文子串和 ASCII 大小写折叠，不搜索未下载的历史。附件记录不表示文件已下载。
- 同一次转发由调用方提供固定 UUID `clientForwardId`，最多 50 条消息、20 个目标，`merged` 至少两条。只重试失败或结果未知的目标，复用原键、原消息及模式。`syncPending: true` 表示远端成功、本地尚未完成校准，不要重复写入。
- 群头像为不超过 1 MiB 的 WebP；角色可设 admin / member。群命令成功后只校准对应 ID，成功返回 `{id, syncPending}`。网络中断且提交结果不确定时，先查群状态，不能盲目重放。群写入不会触发整个通讯录刷新。

### 通讯录

需要列出最新通讯录时，先调用 `contacts.refresh()`，再读取列表。启动、重连、目录通知、普通查询和订阅都不请求 ID 列表。并发刷新共享请求。SDK 校验成功后在 SQLite 中原子替换目录，失败保留上次成功的快照。单项资料查询和撤权清理不依赖刷新目录。

需要立即展示已有目录时，可先用 `contacts.watch({ kind: 'all', initial: 'local' }, onRows, onError)` 订阅。首次读取不等待联网校准；尚无本地目录时收到 `directory_not_ready`。调用方显式执行 `contacts.refresh()` 成功后，原订阅会校准资料并返回更新的列表，无需重新订阅。

```typescript
const book = client.contacts
await book.refresh()
const users = await book.listUsers({ sort: 'name' })
const mine = await book.listGroups({ joined: true })
const discover = await book.listGroups({ visibility: 'public', joined: false })
const bots = await book.listApps({ owner: 'me' })
const members = await book.listGroupMembers(groupId, { role: 'admin' })
const hits = await book.search({ keyword: '研发' })
const stop = book.watch({ kind: 'users' }, onUsers, onError)
const stopPresence = client.presence.watch('user', userId, onPresence, onError)
// 用完分别调用 stop()、stopPresence()。
```

- 2026-12-17：统一使用组织通讯录。`contacts.refresh()` 不再提供 `directoryMode`，请移除依赖该字段的界面分支。
- `getSummary()` 返回当前各类数量。未初始化时，目录列表和汇总返回 `directory_not_ready`；成功取得空目录后列表返回 `[]`。离线可用上次目录与已有资料。
- 用户、群组、应用、群成员列表及搜索直接返回完整轻量数组，不再使用 `offset`、`limit`、`items` 或 `hasMore`。支持 `keyword` 和 `sort: 'name' | 'id'`。应用支持 `owner: 'me' | 'system' | 'others'`，群成员可按类型与角色过滤。资料不足时普通列表可包含 `pending: true`，关键词结果只反映已获资料。
- `getUser / getUsers`、`getGroup / getGroups`、`getApp / getApps` 支持指定 ID 查询；群列表不复制成员名单。停用用户在下一次目录刷新后不出现在用户列表，但仍可按 ID 读取。明确失权时清理相关受限资料。
- 批量按 ID 查询等待加载完成后再从内存装配，保留输入顺序和重复项。不存在、明确失权或加载期间访问范围变化的项可返回 `null`；网络、数据库和资料版本错误仍会拒绝调用。单项请求在途失效时仍报告 `stale_profile`。刷新期间失去的群成员关系或已确认撤销的应用授权不会被旧目录恢复；后续显式刷新可重新获得授权关系。
- `watch` 支持 `users / groups / apps / all / members`，最后一种需带 `groupId`。重连时只自动校准 `watchUser / watchGroup / watchApp` 订阅的单项，旧连接的资料响应不能确认新连接的校准。单个资料变更只补查对应 ID；首次查询和目录刷新 成功后，列表才会批量校准待更新资料，即使目录 ID 没变。
- 明确退群或失去群成员权限时，成员订阅会收到 `[]`，重新授权后可以继续使用原订阅。直接查询仍保留 `not_joined` 等错误。用户上下线不触发资料重查；失权时只重置对应的 Presence，断线时全部回到未知。
- `presence.get` 只读内存，不发网络请求。`presence.watch` 先给出当前值；若状态未知且允许联网，或实时连接重新就绪，SDK 会为仍在订阅且缺少状态的用户、应用按 ID 合批补查，不刷新整份通讯录。已有资料版本并不代表已有在线状态。实时推送优先于在途查询；离线、失败或没有明确结果时保持未知，不推断为离线。页面离开或条目移出可见区时请退订。更新时请同步替换 JS、Worker、WASM 和移动端嵌入内核。
- 本版不需要服务端目录版本表。沿用 V2 的 ID 快照及分类型资料查询。按未部署的前提，不迁移 0.4.0 试验版的目录表。

## 3. 数据与同步机制

- 账号目录使用服务器 ID、规范化地址、用户 ID 的 SHA-256 摘要。每个账号独立 SQLite，凭证不写入数据库。宿主负责确保文件访问权限、密钥保存和账号切换次序。
- Rust 单一业务状态写入者通过异步 Host 请求执行 I/O。数据库采用后台单连接和短事务，不持有写事务等待网络。写入与数据库 I/O 按三级优先级调度，在操作边界切换，给普通和后台任务保留调度机会。建库和升级脚本按版本放在 `core/src/store/migrations/`，不读取旧客户端数据库。
- WS 断开会发出连接状态通知。原有会话 HTTP 恢复与通讯录无关，不会触发目录拉取。手动 `setOnline(false)` 停止联网。
- 更新轻量群卡片不删除已缓存的完整名单和公告。离线可读取最后一次完整快照，联网后按完整快照版本补查。明确失权则优先清除受限资料，不能以离线回退为由继续展示。
- 收到明确撤权通知立即隔离群和关联话题；已确认消息不再可读或可检索，不等待 HTTP 校准。资料删除失败时离线退避重试，启动时先处理待清理标记。若历史隔离本身失败，SDK 会停止当前实例提供查询，应恢复存储后重新启动。`sync.failed` 中 `marked: false` 表示标记和删除都未能写入，此时不能保证进程退出后的隔离。资料清理重试成功发出 `profiles.cleaned`。
- 迟到的历史页不覆盖更高的表情版本和更多的投票答复；投票合并依赖当前服务端答复只增不改的契约，整条撤回优先。分页结合已确认历史区间和额外一条记录判断终点，不按消息序号是否连续推测。
- 资料请求去重并分批，用户、群、应用上限分别为 500、30、100。优先级窗口为 0、5、30 ms；相同 ID 的并发请求共享结果。目录和群成员关系使用 16 字节 UUID，资料使用 Rust 强类型结构；SQLite 表及对外 UUID 字符串不变。资料、目录和紧凑名单常驻账号内存，在线状态不落盘。
- 会话状态与设备消息进度、事件进度、已读位置分别维护。最新页仅建立后续校准起点，不把最新消息 Seq 当成连续水位。同步按固定上界推进，消息及事件回查结果与进度同一事务提交；延期、失败不推进该项。已过期事件遵循服务端可见范围，不承诺永久回放。
- 资料和消息提交后再通知。`messages.changed` 告知变化范围；`message.send_status_changed` 告知 pending、retrying、failed、sent。`sync.completed` 包含单项失败，事件的 `scope` 为 `all`（整轮校准）或 `targeted`（指定会话），旧内核可能不提供范围。`sync()` 返回值不变。整轮异常发出 `sync.failed`。调用方不要将“已连接”或局部补拉完成等同于“已同步”。
- 待发消息直接存入 `messages`，用部分索引恢复任务。受理按会话排队：同一会话按调用顺序暂存、落盘和发送，其他会话不必等待大文件复制。数据库仍只有一个业务写入者。网络错误采用退避并复用原 `client_message_id`，自动重试上限 6 次。
- 回执缺失、身份或序号不匹配时，先定向校准该会话。若尚未确认且此前没有重试，最多再用原键发送一次；持续异常转为 `failed`，错误码为 `bad_receipt`，后续消息继续。手动重试用 `client.messages.retry(localId)`，不要重新调用 `send`。已由同步或实时回显确认的行不会被迟到的失败回退。

## 4. 从源码构建和验证

### 源码导航（0.16.0）

按要修改的行为找入口。不要将 `dist/` 的内部模块路径作为应用依赖，构建产物由源码重新生成。

| 要看什么 | 从哪里开始 | 验证入口 |
|---|---|---|
| 公开 API 与实例 | `typescript/index.ts` 仅公开导出；`typescript/client.ts` 组装各领域，`common/channel.ts` 管理生命周期和请求回执 | `tests/auth.test.mjs` |
| 消息、会话、联系人订阅 | `typescript/common/subscription.ts` 处理初值、合并重读和取消；各领域保留自己的失效判定 | `tests/conversations.test.mjs`、`tests/contacts.test.mjs` |
| 核心调用 | `core/src/runtime.rs` 接收帧，`dispatch.rs` 路由命令，`client.rs` 持有账号状态和写入许可 | `tests/wasm.test.mjs` |
| 消息收发与落库 | `core/src/messages/admission.rs` 按会话受理，`outbox.rs` 发送，`receipt.rs` 校验回执，`commit.rs` 合并回显和历史 | `tests/send.test.mjs`、`tests/consistency.test.mjs` |
| 会话同步、已读和撤权 | `core/src/conversations/` 中的 `sync.rs`、`merge.rs`、`reads.rs` 和 `cleanup.rs` | `tests/reads.test.mjs`、`tests/access-recovery.test.mjs` |
| 资料和名单 | `core/src/contacts/profiles/loader.rs` 合并请求，`resolve.rs` 校验、提交和发布；目录关系单独在 `contacts/directory.rs` | `tests/profiles.test.mjs`、`tests/contacts-scale.test.mjs` |
| 登录、传输与资源 | `hosts/auth/` 和 `hosts/common/` 为共享实现，`hosts/desktop/`、`hosts/web/` 为平台适配；移动桥在 `hosts/mobile.ts` | `tests/auth.test.mjs`、`tests/mobile.test.mjs`、`tests/browser.mjs` |
| 数据库升级 | `core/src/store.rs` 装配版本脚本，旧版本脚本只读；后续变化追加新版本 | `tests/migrations.test.mjs`、`tests/avatars.test.mjs` |

例如排查“发出消息后出现两条”，应先看 `messages/outbox.rs` 的幂等键和 `messages/upsert.sql` 的合并条件，再看 `messages/commit.rs` 发布的本地标识。不要让 UI 自建第二份去重状态。

### 构建命令

需要 Rust 1.90 或已验证的更新工具链（含 `wasm32-unknown-unknown` 目标）、Node.js 和 npm。源码包保留两套依赖锁文件。

```sh
cd client/sdk
rustup target add wasm32-unknown-unknown
npm ci
npm run check
npm run bench:contacts  # 独立客户端进程，包含 Node、Worker、WASM 和 SQLite，排除模拟服务
cargo clippy --locked --target wasm32-unknown-unknown -- -D warnings
```

| 命令 | 验证内容 |
|---|---|
| `npm run build` | Rust Release 构建、复制 Worker 资源、TypeScript 严格类型检查与声明生成 |
| `npm run check:api -- 基线包路径 [当前包路径]` | 使用本地可信 npm 包（.tgz）或解包目录。默认基线为 `artifacts/magicchat-client-sdk-0.17.0.tgz`，当前版本默认为本地构建。需系统 tar。检查公开入口与声明，并用两套声明编译 `tests/api/` 中的调用样例。以 0.16 为基线时还检查旧版事件和帧访问，升级到 0.17 及以上应提示迁移。样例不能替代应用侧编译或运行测试。 |
| `npm test` | 已构建包上的 Node Worker、真实 SQLite、临时 HTTP/WS、移动宿主契约与数据恢复测试 |
| `CHROMIUM=/path/to/chromium npm run test:web` | 本地 Chromium 的 Web Worker、OPFS 写入、关闭恢复和账号写入互斥 |
| `npm run test:server` | 从 `client/sdk/` 通过 Go 测试覆盖层使用仓库根目录 `server/` 的真实路由和内存 SQLite。需 Go 及本地已有依赖，不修改服务端源码，不使用生产数据库 |
| `npm run bench:history` | 临时数据库写入 100 万条合成消息，验证 200 次按 Seq 读取 30 条的索引和 P95。不代表完整 SDK 或手机交互性能 |
| `npm run test:ios:sqlite` | 在 iOS 模拟器的系统 SQLite 上执行全部迁移，并验证转发文本、公开选项索引和撤回清理；需要 macOS 与 Xcode |
| `npm run test:native` | 构建后运行移动宿主的实际 wasmi + SQLite 测试及 C 句柄测试 |
| `npm run bench:history -- 10000000` | 千万条合成消息压力测试，需额外预留数据库、索引和 WAL 空间 |
| `npm pack` | 将已构建的 JS、WASM 与说明封装成 npm 包，原生库单独交付 |

## 5. 原生移动宿主

Android 与 iOS 使用相同的 Rust 原生宿主，在后台串行队列中通过 wasmi 解释执行嵌入的 `core.wasm`，不使用 JIT。SQLite 在原生层执行整笔事务，不经过 React Native 线程。网络和安全存储使用平台 API。打开时必须给出目标服务器、账号及其原生登录返回的 `mobile_session` JSON 字符串；已验证并保存过凭据的账号可以传空引用恢复。只接受 HTTPS 目标，凭据不会写入 SQLite。

### Android

最低 API 26，支持 `arm64-v8a` 和 `x86_64`。在应用工程的 `libs` 放置 AAR，依赖 OkHttp 4.12：

```kotlin
dependencies {
    implementation(files("libs/magicchat-sdk-0.24.0.aar"))
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
}
```

创建 `com.magicchat.sdk.Engine(context, serverId, serverUrl, userId, sessionJson, listener)`。`listener.onFrame(String)` 在后台队列回调，使用 `post(String)` 发送请求。网络由 OkHttp 执行；Android Keystore 管理加密密钥，凭据密文使用不备份目录和原子文件写入。

### iOS

在 Xcode 中添加压缩包的 `ios/` 目录为本地 Swift Package，依赖 `MagicChatSDK`。最低 iOS 16；包含 arm64 设备、arm64 和 x86_64 模拟器的静态库以及 Swift 源码。在应用目标中使用 `import MagicChatSDK`，通过 `try Engine(serverID:serverURL:userID:sessionJSON:receive:)` 创建引擎。网络由 URLSession 与 URLSessionWebSocketTask 执行，凭据存入当前设备 Keychain，使用系统 SQLite。搜索迁移通过相关 CTE 分层提取消息正文，兼容系统 SQLite 的解析栈限制；只索引公开文本和选项标签，转发顺序与撤回清理规则保持一致。交付包不是已经编译、签名和真机测试过的应用。

### TypeScript 与原生边界

**隔离迁移实例（不替代账号管理器）。** 从主入口导入 `createMigrationClient({ serverId, serverUrl, userId, host, online })`。仅传入独占、按账号隔离的目标库宿主，不能指向旧客户端库。启动使用专用 `migration.start` 帧，旧内核不支持时停止，不得降级为普通启动。在线实例先用宿主认证查询本人身份，离线实例只用于已隔离目标的复核。若目标库已有草稿、待发或待确认已读，会返回 `migration_local_work`，不能以清理队列绕过。

迁移实例不启动实时连接、自动补发和已读同步，禁止普通业务写入，允许明确的本地缓存更新。调用 `sync({ conversationIds })` 定向校准（每批最多 100 个），再用 `conversations.get`、`messages.list/get` 和 `storage.getUsage` 复核。`cacheAttachment({ conversationId, messageId, fileId })` 仅在线使用，重新核对可见消息的直接引用，复用 SDK 附件下载及缓存逻辑。权限未知、回查失败时不得用旧文件填充。禁止的命令返回 `migration_restricted`。无论成功失败均须 `close()`，实例不能转为普通客户端。旧任务冻结、凭据唯一所有者、持久化交接和后续普通实例启动由应用负责。

移动端多账号从 `@magicchat/client-sdk/mobile` 导入 `createAccountManager`，应用只创建一个管理器：

```typescript
import { createAccountManager, type NativeAccountBridge } from '@magicchat/client-sdk/mobile'
declare const bridge: NativeAccountBridge // 由 Expo 等宿主转发到原生模块
const accounts = createAccountManager({ bridge })
const saved = await accounts.list()
if (saved.length) {
  const { client } = await accounts.restore(undefined, { online: false })
  await client.setOnline(true)
}
```

- 桥接层将 `accountKey/listAccounts/loadAccount/saveAccount/removeAccount` 转发给 Android、iOS 的 `AccountStore`（Android 存储方法额外传入应用 Context），在后台线程完成。列表返回 JSON 数组字符串，跳过损坏的资料；`loadAccount(key)` 单独读取并校验目标账号，返回 JSON 对象字符串或 null，不返回凭据。账号键由原生端根据服务器标识、规范化地址和用户生成，不依赖 JS Web Crypto。
- 桌面和移动端只在交接成功后更新默认恢复账号。旧实例关闭后若新实例上线失败，调用 `restore()` 重新打开上次成功的账号。对当前有效账号重复登录会返回 `account_busy`，原实例保持可用；要更换凭据应先显式关闭原实例。
- `openEngine(target, sessionJSON, emit)` 返回下文的 NativeEngine。仅登录时传入首次会话，恢复时传 null。索引仅含身份、公开资料和最后使用时间；原生 Engine 独占后续轮换和凭据保存。不可同时启用旧认证刷新器，也不要向页面暴露桥接对象或记录帧内容。
- `login/loginWithThirdParty/restore/switchTo` 返回 `{account, client}`。切换时允许两个不同账号的引擎短暂共存，按实例分发回调；新实例先离线启动并校验，旧实例确认关闭后才上线。通过管理器 `close()` 保留账号，`remove(key)` 仅移除本机记录和凭据，`logout()` 还请求远端撤销。离线退出不保证远端已撤销。单独使用下文的 Engine 不自动创建账号索引。

框架绑定只需要创建对应引擎，将 UTF-8 JSON 字符串双向转发。`openEngine` 表示集成方暴露给 JS 的原生构造函数，返回有 `post(string)`、`close()` 的对象；它不是 SDK 内置的 React Native 插件。

```typescript
import { createClient } from '@magicchat/client-sdk'
import { nativeMobileHost } from '@magicchat/client-sdk/mobile'
const host = nativeMobileHost((target, emit) => openEngine(target, emit))
const client = await createClient({ serverId, serverUrl, userId, host })
await client.start()
```

两端会先发 `ready`，再由 `start()` 初始化业务状态。原生引擎 `setForeground(false/true)` 会协调上报和联网暂停、恢复；若宿主需要后台保持连接，则用 `client.device.setForeground` 并独立管理网络状态，不要重复驱动两种生命周期入口。退出登录调用 `logout()`；仅结束实例使用 `close()`。不要向业务层开放原生 IO 结果帧的写入权限。

Android / iOS 的 `Engine.readApplicationJSON` 只供可信原生宿主读取同源 JSON，复用当前实例的认证传输，不经过聊天命令分发。宿主必须在原生端固定允许的资源名称和查询参数；不向 JS 转发通用资源选择、路径、请求头或凭据。只允许 GET、单个资源段和可选 UUID；Android 在 IO 线程调用。应用负责返回数据的解析、取消等待和实例切换后的结果校验。

原生引擎用 `ready.value.closeAck = true` 声明支持关闭回执。调用原生 `close()` 后仍须转发最后的 `{"t":"closed"}`，收到后才移除监听。即使投递失败也不能提前解绑。`nativeMobileHost` 同时等待关闭调用和回执，超过 35 秒以 `sdk_close_unconfirmed` 拒绝，不能视为账号锁已释放。旧桥未声明该能力时只等待桥自身关闭。重开同一账号前必须等待上一实例关闭成功。

原生引擎终止时通道在清空订阅前发出 `sync.failed`（`scope: "engine"`），按托管实例的终止规则处理。通过管理器将离线恢复的同一账号切回在线时，先验证本人身份，再启动联网。临时网络错误保留本地实例；身份复核明确失效时，即使原生端只返回错误而未另发事件，也会收回实例并通知一次。注销本机凭据清理失败会返回 `local_logout_unconfirmed`，不应提示已完成本机退出。

### 从源码重建

在 SDK 目录执行。Rust 版本与桌面端相同，需 Python 3。Android 还需要 JDK 17、SDK 36、NDK 27，设置 `ANDROID_HOME` 和 `ANDROID_NDK_HOME`。`MOBILE_CLASSPATH` 指向 OkHttp、Okio、Kotlin 标准库 JAR 的类路径；未指定时使用脚本列出的本地 Gradle 缓存版本。

```sh
rustup target add aarch64-linux-android x86_64-linux-android
npm run build:android
rustup target add aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios
npm run build:ios
```

结果位于 `dist/mobile/packages/`。iOS 在 Linux 上可交叉编译 Rust 静态库；Swift 编译、最终链接和设备测试需使用带 iOS SDK 的 Xcode。若只需要自有移动宿主，仍可使用下面的 JS 方案。

### 自定义移动宿主

`mobileHost({ open })` 的 `open(target, receive)` 由移动宿主实现，负责创建或连接独立后台执行环境，返回带 `post(frame)`、`close()` 的通道。后台通过 `runMobileEngine(target, runtime, send)` 执行内核：

1. `runtime.wasm` 可给出 WASM 字节，或提供已实例化的 `Core` 导出（`memory`、`reserve_input`、`dispatch`、`output_len`）。每账号独立实例，宿主在下一次调用前完成输出复制。
2. `openDatabase(accountKey)` 提供后台线程使用的同步 SQLite 子集：`execSync`、`getAllSync`、`closeSync`。UUID 参数使用 16 字节 Uint8Array，查询及写入必须在同一连接上按提交顺序执行。
3. `transport.request` 返回未经 JS 数字转换的服务端 JSON 文本。`openSocket` 回传文本帧及断线通知，返回关闭函数。宿主必须将认证限制在目标账号并负责安全凭证、会话刷新和后台资源释放。
4. 后台 JS 驱动需要 TextEncoder、TextDecoder、计时器和 Web Crypto，实际移动运行时若不提供这些能力，需要平台绑定。不能直接在负责交互的 React Native JS 线程调用同步数据库方法。

## 6. 验证边界

- 本机已验证浏览器多标签页身份互斥、请求期间身份切换、桌面跨进程互斥、HTTP 降级、断线及乱序回包、资料降权、历史终点、SQLite 持久化和 Go 路由联调。
- Linux 合成基准：1,000 万条消息，200 次按复合索引查询，每次 30 条，查询 P95 约 0.11 ms。它只测数据库读取，不包含端到端消息装配、网络或渲染。
- 在 Linux 执行 `cargo build --release --locked --manifest-path native/Cargo.toml` 后，`python3 benchmarks/native.py 100000` 可复现原生 C ABI 草稿读写和重启检查。本次 10 万次操作期间，进程 RSS 十个采样点约 19.5 MiB。它不能证明真机无内存泄漏。
- Android 和 iOS 仍需设备测试：前后台切换、休眠后重连、凭据轮换、附件传输、离线发送恢复、帧率、功耗及长期内存。iOS 的 Rust 静态库可交叉编译，Swift 最终编译与链接需 Xcode。媒体转码、播放器、系统分享和全文检索不在本包范围内。

## 7. 附件管理

文件、图片、视频和语音消息统一使用 `message.body.file_id` 作为附件标识。下载地址是短期凭据，不保存到 SQLite，也不作为缓存键。SDK 只管理资源；如何打开、播放或另存由调用方决定。

### 7.1 先查状态，再决定是否下载

```typescript
const id = message.body.file_id
// 只查本地 SQLite 和文件系统，不会发 HTTP 请求。
const current = await client.attachments.getState(id)
const stop = client.attachments.subscribe(id, state => {
  // downloaded：打开；queued/downloading：等待或显示进度；failed：重试。
  showAttachmentStatus(state)
})
// 调用者实际需要文件时再执行。相同账号、相同 ID 的并发请求共享一次下载。
const file = await client.attachments.get(id, { priority: 'high', retain: true })
try {
  await useLocalResource(file.localUri)
} finally {
  await client.attachments.release(id)
  stop()
}
```

`getStates(fileIds)` 是批量本地查询，最多 5,000 项，结果保留输入顺序和重复项。状态查询不会创建 Blob URL；`get` 和 `download` 返回可访问的 `localUri`。不要将 `localUri` 作为永久路径落盘；浏览器使用当前 Worker 创建的 Blob URL，关闭或释放后失效。

| 状态 | 含义 |
|---|---|
| `not_downloaded` | 没有本地文件、文件丢失、大小不符或下载已取消 |
| `queued` | 已等待合并签名请求或空闲下载槽位 |
| `downloading` | 正在传输，使用 `downloadedBytes` 和 `sizeBytes` 展示进度 |
| `downloaded` | 本地文件存在、字节数匹配且缓存索引已提交 |
| `failed` | 传输或存储失败，`error` 给出原因，可再次调用 `get` |
| `expired` | 签名服务确认 ID 不可用，或本地最后一个已知消息引用失效 |

`subscribe(fileId, handler)` 先报告当前状态，之后报告变化，返回取消订阅函数。下载进度通常每 120 ms 合并通知；`client.subscribe` 还会收到 `attachment.progress`（`direction / transferId / bytes / totalBytes`）。上传的传输 ID 在取得服务端文件 ID 前用于关联本地任务。移动原生宿主提供中间进度，桌面和 Web 的 FormData 上传报告开始和结束，发送成功以服务端确认消息为准。

`cancel(fileId)` 取消该附件的共享下载。单个调用者通过 `signal` 取消等待不会中止其他调用者。已在本地受理的发送任务不受取消订阅影响。第一版不提供跨进程半文件续传。

### 7.2 上传与可靠发送

```typescript
// 独立上传：适用于需要在正文中引用文件 ID 的场景。
const resource = await client.attachments.upload({ source, name: '说明.pdf', contentType: 'application/pdf' })
// 发送附件消息走专用接口，不需要先调用 upload。
const pending = await client.messages.sendFile({ conversationId, source, name: '说明.pdf' })
await client.messages.sendImage({ conversationId, source: imageSource, caption: '示意图' })
await client.messages.sendVideo({ conversationId, source: videoSource, name: '演示.mp4' })
await client.messages.sendVoice({ conversationId, source: voiceSource, contentType: 'audio/mp4', durationMs: 3800 })
```

- `source`：桌面端传绝对路径或 `file:` URL；浏览器传 `File` 或 `Blob`；Android 可传绝对路径、`file:` 或已授权的 `content:` URI；iOS 使用沙箱路径或已授权的文件 URL。使用临时来源时确保在受理前仍可读取。不要把来自远端消息的字符串当成本地上传路径。
- 也可调用 `messages.sendAttachment(kind, input, options)`。`kind` 取 `file / image / video / voice`，分别走 `messages/files`、`messages/images`、`messages/videos`、`messages/voices`。这四类接口不接受以普通消息 JSON 直接替代 multipart 上传。
- 文件上限 500 MiB，图片 5 MiB（PNG 或 WebP，最大边 1920 px），视频 100 MiB（MP4 或 WebM），语音 1 MiB（WebM/Opus 或 M4A/AAC，1～60000 ms）。最终以服务端校验为准，语音需传正确的 `contentType`。SDK 不进行媒体转码。
- 发送前将用户选择的文件复制到账号私有目录。只有暂存和待发送消息都持久化完成，才返回 `pending`。重启时使用原副本和原 `client_message_id`，重试不依赖原始路径。独立 `upload` 只在线执行。文件、视频、语音确认后可将等长上传副本转成缓存；图片可能由服务端转码，按返回的 ID 重新获取实际版本。

### 7.3 缓存、权限与容量

- `client.storage.getUsage({ signal }?)` 返回本账号的 `history`、`avatars`、`stickers` 和 `attachments` 分项，每项为 `{ count, sizeBytes }`。历史只估算本地已确认消息的 JSON 字节，不包含 SQLite 索引、空闲页、草稿或待发记录。分批读取期间数据可能变化，不作为精确磁盘用量。
- `client.storage.clearCache()` 统一清理当前账号的空闲附件、头像和表情图片，返回 `{ removed, skipped }`。不会删除聊天记录、草稿、待发文件、表情目录和元数据，也不会更改服务端收藏。正在使用的资源待释放后可再次清理。
- `client.storage.clearAttachments(kind)` 按 `image / video / voice / file / other` 分项清理，返回 `{ removed, skipped }`。统计和清理均按文件 ID 去重，按最近的有效直接消息引用归类；没有直接引用的文件归入 `other`。清理沿用草稿、待发、下载任务和已持有句柄的保护，非法类别不会退化为全部清理。此接口需要新版内核；普通清理和头像接口不变。

- 先查缓存，缺失才向 `POST /api/client/temporary-files/read-urls` 批量申请短期地址（单次最多 100 个 ID）。个别 ID 不存在时拆批隔离；签名失效时可重新取址一次。对象存储下载不携带业务认证头或 Cookie。Web 端需要对象存储允许对应来源跨域读取。
- 流式写入 .part 临时文件，校验实际字节数，再由宿主提交正式文件并登记 SQLite。启动时清理孤立临时文件，保留未完成发送的暂存副本。**不为附件计算内容哈希**，能发现截断和大小变化，不能发现等长内容被替换。
- `getUsage()` 返回 `{count, sizeBytes}`，仅统计已登记的完整缓存。`remove(id)` 返回本次是否删除，`clearCache()` 返回 `{removed}`；不会删除原始源文件、待发副本、草稿引用或 `retain: true` 使用中的缓存。每次主动保留均应匹配一次 `release(id)`。显式清理可能删除服务端已过期的本地副本。
- 创建时可配置 `attachments: { maxCacheBytes, maxConcurrentDownloads, maxConcurrentUploads }`。默认软预算 2 GiB，下载 3、上传 2，单项并发配置限制为 1～8。超预算优先淘汰长期未使用、仍可向服务端取址的旧文件。离线、受保护或无法确认可重下载时，实际占用可高于软预算。
- v2 本地库从 v1 事务升级。`attachments` 只保存文件 ID、大小和时间；`attachment_refs` 追踪正文含 `file_id` 的已知消息引用。撤回或失去会话权限时，仍有其他有效引用就保留，最后一个引用失效则阻止读取并清理。SDK 不能撤回已另存的外部文件，离线时也无法感知未收到的权限变化。
- 如使用自定义 JS 宿主，应在 `Platform.files` 实现 `Files` 契约，上传请求支持 `form`。文件流只经过宿主，跨 WASM 边界的是 ID、进度、大小、元数据和操作结果。
