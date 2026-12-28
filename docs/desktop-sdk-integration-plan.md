# Desktop 接入 Client SDK 0.24.0：现状对照与实施方案

**状态：D7 已将默认本地开发、构建和安装包资源配置切换到 Client SDK。Linux x64 默认入口目录包隔离验证通过，尚未正式发布。**　｜　Desktop 2.9.2 / Electron 43.2.0　｜　SDK 0.24.0

**当前结论：无需额外开关即可使用 SDK 收发；不等同于具备生产发布条件。** SnapKit 0.5.0 与 PipeWire 依赖已在本机补齐，完整类型检查和绑定加载通过。原生设备、真实系统交互、跨平台签名安装和生产升级回退仍需补验。D0～D6 及前文接口盘点是历史基线，最新状态以文末 D7 为准。

本方案以仓库工作树为准（HEAD `316a6191`，包含未提交的 SDK 0.24.0），不是对该提交本身的发布声明。路径相对仓库根目录。D1 保留正式登录与 AccountRuntime，候选入口使用独立配置、SDK 账号目录和 IPC 白名单，不迁移正式版数据。

## 1. 先做哪些决定

| 决定 | 为什么 | 对实施的约束 |
|---|---|---|
| Main 唯一持有账号管理器，SDK Worker 执行聊天内核 | 现有窗口已通过预加载桥访问 Main；刷新凭据和发件箱必须只有一个所有者 | 一个应用实例只有一个活动账号；窗口不能另开 SDK、刷新凭据或写聊天库 |
| 保留界面和窗口权限，替换 Main 内部业务实现 | 消息列表、输入、任务独立窗、媒体协议和 SnapKit 都已落地 | 先保留能表达新语义的 IPC；不能表达的状态显式升级，不能伪造服务端序号 |
| 以整个账号为单位选择新旧实现 | 同一账号同时跑两套认证、实时连接或重试会导致会话失效或重复发送 | 仅在启动前选定实现；禁止按单个请求失败自动回落到旧链路 |
| 新目录、新登录、旧数据只保留不导入 | 原库与 SDK 库的账号键、表结构、消息身份不同 | 候选期不打开旧聊天库；正式升级先解决未发送数据，不能靠清库完成切换 |

**不采用的方案：** Renderer 直接接 SDK 会把文件和账号能力带入多个窗口；把整个 Client 做成通用 IPC 代理会绕过任务窗的细粒度授权；在旧运行时里只替换消息发送会留下第二套刷新、同步和重试机制。保留界面并按账号整体替换的代价，是需要一层明确的 DTO 转换和一段隔离验收期。

## 2. 已核实的现状和差异

Desktop README 仍有“尚未实现聊天”的旧说明。实际入口已创建聊天数据库、联系人、消息、媒体、项目及实时服务，不能按新建空白客户端规划。

| 领域 | 现有实现与证据 | 接入后的处理 |
|---|---|---|
| 入口与身份 | `client/desktop/src/main/index.ts:459` 创建 AuthController；`client/desktop/src/main/auth-controller.ts:151` 自行恢复和刷新会话，`:994` 注入取令牌函数 | 保留服务器配置、登录交互、错误文案；把活动会话、刷新、登出和账号交接交给 SDK |
| 账号存储 | `client/desktop/src/main/auth/app-config-store.ts:34`、`:91` 将登录偏好、加密会话和其他设置保存在同一配置文件；`client/desktop/src/main/auth-controller.ts:776` 另存加密密码 | “记住登录表单”和“恢复会话”是两件事。保留现有桌面表单偏好策略；不把密码放进 SDK 偏好，不复制旧刷新凭据，不改 Web 的记住密码功能 |
| 运行时 | `client/desktop/src/main/account/account-runtime.ts:761` 至 `:869` 创建 chat.sqlite、AuthenticatedClient、多种 Manager 并启动实时服务 | SDK 模式不构造上述聊天运行时。项目、任务的业务校验、响应转换、窗口行为保留；请求改用同一 SDK 实例 |
| 本地消息与重试 | `client/desktop/src/main/account/database/account-schema.ts:41`、`:46`；`client/desktop/src/main/account/database/outgoing-message-repository.ts:29`、`:359` 使用 optimistic 标识，存在将 sending 改成 failed 的恢复逻辑 | SDK 的待发标识是数字 localId，关联键是 clientMessageId。旧 failed 也可能只是回执丢失，不得批量重发 |
| 草稿 | `client/desktop/src/renderer/features/chat/chat-page.tsx:146`、`:166`、`:642` 在 React 和按 targetId/会话分组的 Map 中保留正文、提及、回复及 Markdown 模式 | 接到 Main 持有的 DraftEditor；此处没有查到可直接批量导入的持久草稿表。正在编辑的文字必须在切换前由用户保存或确认 |
| 窗口与权限 | `client/desktop/src/main/index.ts:354`、`:577`、`:684`；`client/desktop/src/main/task-window-policy.ts:107` 只允许任务窗分享当前任务卡片 | 保留来源窗口、主框架、账号、项目和任务检查；媒体预览窗不得获得聊天写权限 |
| 退出与更新 | `client/desktop/src/main/index.ts:1031` 等待截图和录屏清理，调用 auth.close() | 把 SDK 关闭也纳入同一退出等待流程；关闭窗口到托盘不等于关闭账号，更不等于登出 |
| 分发 | `client/desktop/electron-builder.yml:4` 启用 ASAR，`:17` 已有额外资源；`client/sdk/hosts/desktop.ts:27` 用相对 URL 启动 Worker | 发行包必须保留 SDK 模块树、相对 WASM 路径和可解析的 ws；仅开发环境可运行不算通过 |

## 3. 目标架构和窗口契约

```text
主窗口 React ── desktop ──────┐
任务独立窗 ──── taskWindow ───┼─ Preload 具名 IPC ── Main 校验来源、身份、参数
媒体预览窗 ──── mediaPreview ─┘                      │
                       ┌────────────────────────────┴─────────────────────┐
                   桌面平台服务                                      账号服务
       窗口、托盘、通知、选文件、截图、更新            AccountManager → 当前 Client
                       │                             │           │
                 受限媒体协议 ←── 资源句柄表 ──────────┘       Node Worker
                                                        WASM / SQLite / 网络
```

### 3.1 建议的最小代码边界（以下为拟新增或改造，不是现有 API）

- `client/desktop/src/main/sdk/owner.ts`：仅这里创建 `createAccountManager({directory, safeStorage})`。封装服务器选择、登录、恢复、切换、关闭和登出。SDK 返回已启动的 Client，不能二次 start。Main 不取令牌，不另开 WS。
- `client/desktop/src/main/sdk/account-data.ts`：在旧 AccountDataFacade 的调用边界逐组接入，首批只做列表、单页和订阅。按需拆分消息、通讯录、项目适配；不创建与 SDK 同职责的 Manager。
- `client/desktop/src/main/sdk/draft-views.ts`、`resource-handles.ts`：仅保管不能跨 IPC 传输的编辑句柄、快照引用、文件句柄和它们所属的窗口，窗口销毁时统一释放。防抖、写入队列、发送锁、待核对状态仍在 SDK。
- `client/desktop/src/shared/account-data.ts`、`src/preload/index.ts`：新增受限的草稿和订阅契约，按需要扩展消息状态。Renderer 不接收原始 Client、凭据、绝对路径或可任意调用的 method/path。保留任务窗和媒体窗各自的白名单。

### 3.2 账号与订阅时序

1. 获取应用单实例锁后，在 Electron ready 且系统密钥可用时创建唯一管理器。用 `createAuth(server).getInfo` 探测服务器，验证码走 `requestEmailCode`，登录只调用管理器的 `login` 或 `loginWithThirdParty`；原第三方窗口只负责授权跳转和回调校验，不再自行兑换第二份会话。
2. 仅按明确保存的 SDK 账号键恢复；核对服务器 ID、规范化 URL、用户 ID。无匹配、明确退出或凭据失效均回到登录页，不用“最近账号”兜底。Linux basic_text 或系统密钥不可用时不降级明文。离线恢复若启用，只读；联网后先复核身份再开写。
3. Main 为每次绑定分配新的 targetId 和实例代次。读写前同时检查调用窗口、主框架、targetId 与当前实例；异步完成后再检查一次。A→B→A 也不得复用 A 的旧回调、资源地址、弹窗或订阅令牌。
4. 切换新账号前，停止旧视图新增提交并完成已发出的编辑 IPC，等待 SDK 保存；交给 `switchTo` 验证目标并协调关闭。验证或保存失败且原实例仍有效时恢复原视图；若原实例已关闭，仅按管理器实际 current() 重建或回登录页，不猜测会话。禁止同时启动两个发送队列。
5. 订阅按实例和查询参数复用；Main 给窗口发送带代次和订阅 ID 的初始快照及后续替换快照。取消订阅、刷新、窗口销毁或失权即释放；拒收迟到结果。失效或历史权限收缩时先撤下不可见内容，包括独立预览、搜索、引用和旧通知跳转。
6. 托盘保活与进程退出分开。退出/更新安装时先阻止重入，完成输入交接，等待资源与管理器 close；存储失败显式提示，不能报告“已全部保存”。显式 signOut 才调用 logout，远端撤销未确认要单独提示。进程崩溃或强制退出不保证最后一次未到达 Main 的输入可恢复。

依据：`client/sdk/hosts/common/accounts.ts:86`、`:257`，`client/sdk/typescript/client.ts:64`，`client/sdk/typescript/common/channel.ts:196`。账号管理器提供的能力不等于要新增多账号产品入口。

### 3.3 三条必须先对齐的消息契约

**聊天读模型。** 以 `messages.watch/list`、`conversations.watch` 的快照为准。已确认行使用服务端 id、seq；待发/重试/失败行用 localId，按 clientMessageId 与回执合并。旧 DTO 要求 id 和 seq（`client/desktop/src/shared/account-data.ts:386`），应改为可区分状态的联合类型；虚拟列表 key 只用于渲染。任何待发行、话题源虚拟行都不参与历史游标和已读推进。发生 gap 不跨缺口确认已读。正文优先 parsedBody，撤回覆盖旧投影，未知正文明确降级。

**编辑与发送。** 旧 `draftsRef` 不再承担持久化。建议增加以下具名 IPC，名称仅表示拟定契约：

| 调用 | Main 行为 | 失败与恢复 |
|---|---|---|
| `draft.open(targetId, conversationId)` | 绑定 `drafts.bind`，返回窗口专属 viewId 和当前投影。订阅后续状态 | 首读未结束仍接受输入；旧读取不能覆盖新编辑 |
| `draft.edit(viewId, editSeq, content)` | 输入即入 IPC，按视图序号拒绝迟到编辑；验证 text、提及范围、replyTarget 与 markdownMode，调用 update | 只确认 Main 已接收，不等于已写盘；不要再叠一层 UI 防抖 |
| `draft.submit(viewId, snapshotId)` | 按 Main 发出的不透明标识找到当前展示版本的**原始 SDK 快照**，核对最后编辑已到达，再用 editor.send 从快照构造正文和引用 | 不能把序列化快照传回 SDK，不能用新快照配旧正文。提交即允许下一句；成功不再发空草稿 |
| `draft.resolve(viewId, reviewId, restore)` | 只接受当前 pendingReview 对应的原始标记。先展示队列与聊天记录，用户选择合并原文或只保留后续编辑 | 结果不明不重发；旧确认框不得解除新一轮核对。明确未受理由 SDK 合并正文并调整提及偏移 |
| `draft.flush / draft.close` | 切后台、账户交接时等待 flush；窗口离开只释放自己的句柄，同会话其他窗口不受影响 | UI 销毁不再重新提交整份文字。写失败保留编辑并提示，账号关闭后拒绝旧调用 |

同会话多视图若可同时编辑，除 editSeq 外还要检查共享内容版本；出现冲突刷新另一视图，不默默覆盖。纯保存状态变化不应使同一正文失效。附件、截屏或临时转写不消费原有文字；需要核对的非正文操作用 `sendOther`，不得把录音和文件路径写入草稿。依据：`client/sdk/typescript/draft-session.ts:89`、`:233`，`client/sdk/core/src/messages/outbox.rs:56`。

**受理与重试。** 普通发送成功只说明本地已受理；状态来自 SDK 的消息页和投递事件。重试必须指向原 localId，禁止重新 send。`client/desktop/src/renderer/components/send-namecard-button.tsx:85` 当前为目标留存 clientMessageId；`client/sdk/typescript/messages.ts:140` 普通发送不接受自定义消息键。不能把原调用的“再次点击”直接映射为新消息。先在 Main 关联操作与 SDK 已受理行，失去回执后核对；若要求跨进程自动幂等重试，先补 SDK 契约，未解决前禁用此类自动重试。转发另有 clientForwardId，只重试失败目标。

## 4. 全量接口对照表

以 `client/desktop/src/preload/index.ts:37`、`:251` 及 `client/desktop/src/preload/media-preview.ts:26` 的**对象叶子成员**为口径。主窗 137、任务窗 26、媒体窗 12，共 175 项，包含各窗口的 platform 常量和事件，同名成员按窗口分别计数，不是 175 个独立后端功能。

表中“替换”指业务交 SDK，仍需校验和 DTO 转换；“保留”指平台或业务 UI 归 Desktop；“验证”表示不能声称已有等价能力。右列 SDK 成员省略 client 前缀。

### 4.1 主窗口：认证与账号数据

| 桥对象 | 当前成员 | 接入决定与关键语义 |
|---|---|---|
| desktop.auth | getServer, getServers, saveServer, deleteServer | 保留服务器目录、默认项、地址合法性与有登录记录时的变更保护 |
| desktop.auth | checkServer, checkServers, connect | 保留选择和可用性展示；探测使用 createAuth.getInfo，不因探测关闭当前账号 |
| desktop.auth | signIn, signInThirdParty, sendCode | 替换为管理器 login、loginWithThirdParty 和认证入口 requestEmailCode；保留冷却提示 |
| desktop.auth | restoreLastSession, signOut | 显式键 restore、logout；不能把 close/remove 当远端撤销 |
| desktop.accountData | initialize, leaveRealtime, getSyncState, retryRealtime, refreshAll | 初始化只订阅已启动实例；离开账号走管理器 close，重连用 reconnect，刷新按范围 sync。局部刷新不当成全局就绪 |
| desktop.accountData | getProfile, updateProfile, uploadProfileAvatar | account.getMe/updateProfile/uploadAvatar；保留裁剪，上传输入由 Main 校验，资料事件更新登录摘要 |
| desktop.accountData | listConversations, markConversationRead, setConversationPinned, setConversationMuted, dismissConversation | conversations.list/watch、markRead、pin、mute、dismiss；区分隐藏、恢复与删除，发送不自动推进已读 |
| desktop.accountData | listMessages, loadBeforeMessages, getLocalMessageContext, listLocalMessagesAfter | messages.watch/list，beforeSeq/afterSeq 互斥。纯本地请求仅用 localOnly；定位未命中时另行明确允许联网 locate |
| desktop.accountData | searchLocal, listLocalAttachments | contacts.search + messages.search；messages.listAttachments。保留排序、分组和本地语义。旧 offset 与新 cursor 不可互传 |
| desktop.accountData | openTopicConversation, listLocalTopics, createMessageTopic, archiveTopic | 本地列表优先 conversations.list({parentId})，需验证关键词、归档与分页；topics.get/list/create/archive；查看不隐式 participate |
| desktop.accountData | refreshGroupProfile, getConversationInfo, createGroupConversation, addGroupMembers, manageGroup, uploadGroupAvatar | contacts.getGroup/listGroupMembers、conversations.get/create、groups.addMembers/rename/setAnnouncement/setVisibility/removeMember/setMemberRole/leave/dissolve/setAvatar；解绑项目另走受控 DELETE |
| desktop.accountData | sendTextMessage, sendRichMessage | 文字、Markdown、链接通过编辑器；选择、图表、任务和实体名片转 SDK 协议正文。保留输入校验，单独核对幂等键差异 |
| desktop.accountData | retryMessage, forwardMessages, revokeMessage | messages.retry/forward/revoke；仅对原本地任务重试；转发按目标处理 sent、failed、syncPending |
| desktop.accountData | setMessageReaction, submitChoiceResponse, listMessageReactionUsers | messages.react/vote/listReactionUsers；核对多选、版本变化与参与者分页 |
| desktop.accountData | sendConversationStatus, onConversationPresenceChanged | typing.start/stop/watch 与 presence.watch 分开；失焦、切会话与后台停止上报 |
| desktop.accountData | selectMessageFile, importMessageFile, releaseMessageFile, selectMessageMedia | 保留系统选择、拖放、粘贴、来源校验、令牌与清理。Renderer 不得提供任意绝对路径 |
| desktop.accountData | sendFileMessage, sendImageMessage, sendVideoMessage | messages.sendFile/sendImage/sendVideo；核对字幕、提及、回复和大小；待 SDK 完成暂存再清理桌面源副本 |
| desktop.accountData | resolveUserNames, resolveContact, getContacts, refreshContacts, openContactConversation | contacts.getUsers/getApps/getGroups、listUsers/listGroups/listApps、watch/refresh；直聊或应用会话用 conversations.create，按返回的会话 ID 打开 |
| desktop.accountData | createClientApp, getClientApp, updateClientApp, deleteClientApp, regenerateClientAppSecret | apps.create/get/update/setEnabled/delete/regenerateSecret；只在获授权操作中读取 getCredentials，轮换结果不落日志或广播 |
| desktop.accountData | selectClientAppAvatar, uploadClientAppAvatar, getAvatar, invalidateAvatar | 保留选择与处理；apps.uploadAvatar、avatars.acquire/remove。实体头像、项目封面分开；换图不提前释放旧图 |
| desktop.accountData | listBindableProjects, listProjects, createProject, bindConversationProject | 保留 ProjectManager 业务投影，改用 request 调用项目列表、创建、群关联查询和项目绑定白名单 |
| desktop.accountData | listProjectTasks, getProjectTask, createProjectTask, updateProjectTask, deleteProjectTask | 保留任务输入校验、筛选和 DTO；request 传 method、相对 path、query 或 JSON，不拼带查询串的 path |
| desktop.accountData | listProjectMembers, listProjectTaskAssignees, listProjectTaskActivities, addProjectTaskComment | request 请求成员、活动、评论；旧 users/resolve 改为 contacts.getUsers，验证任务成员不在本地目录时仍有正确名字 |
| desktop.accountData | uploadProjectTaskImage, readProjectTaskImage | 验证独立 attachments.upload 与授权读取。保留任务上下文、文件签名与 Markdown 引用检查；不经普通消息发送 |
| desktop.accountData | onSyncStateChange, onChanged | SDK 订阅适配当前 UI 状态和增量失效；重订阅时取消旧监听，避免逐事件全量拉取 |

### 4.2 主窗口：系统与媒体

| 桥对象 | 当前成员 | 接入决定与关键语义 |
|---|---|---|
| desktop.media | ensureCached, checkCached, onDownloadProgress | attachments.acquire/getState/getStates/watch；只查缓存不能触发下载，进度按当前任务和账号分发 |
| desktop.media | revealCached, copyImage, openPreview | 保留 Finder/资源管理器、剪贴板和预览窗口。Main 用受限资源句柄，不把 SDK 路径交给页面 |
| desktop | setActiveConversation, setUnreadAttention, onPlayMessageSound, onOpenMessageNotification | SDK notifications.subscribe、conversations.watchUnreadSummary 提供事实；Main 结合窗口聚焦、免打扰和系统权限决定提醒，按消息身份去重 |
| desktop | captureScreenshot, recordScreen, stopScreenRecording, onScreenCaptureChanged | 保留 SnapKit、权限、热键与预览；用户确认后才通过受控选择令牌接入 SDK 发送 |
| desktop | getStorageInfo, openStorageDirectory, calculateStorageUsage | SDK storage.getUsage 只覆盖 SDK 管理的内容；旧库与用户导出另计。不能把清缓存等同于删除全部数据 |
| desktop | getAppSettings, setTheme, setContentZoom, setNotificationSettings, openNotificationSettings, setShortcutSettings, setShortcutRecording | 保留平台设置和兼容旧键；若后续统一偏好，使用 createDesktopPreferences，不存凭据或聊天状态 |
| desktop | openHomepage, openExternalLink, openWebLink, copyText, editComposer, getSystemInfo | 保留现有外链、剪贴板、编辑菜单和环境信息策略 |
| desktop | checkForUpdates, downloadUpdate, installUpdate, restartToInstallUpdate, onUpdateProgress | 保留下载校验与更新；重启安装也须等待 SDK 关闭 |
| desktop | onOpenSettings, onRequestSignOut, onRequestQuit | 保留菜单事件，显式退出登录和退出应用分别处理 |
| desktop.windowControls | platform, getMaximized, minimize, toggleMaximize, close, quit, onMaximizedChange | 保留窗口与托盘策略，只有应用退出才结束账号服务 |
| desktop.taskWindows | open, notifyChanged, onChanged | 保留窗口路由和任务更新；只向同一账号、同一上下文的窗口通知 |

### 4.3 独立窗口：只保留获准的子集

| 桥对象 | 当前成员 | 接入决定与关键语义 |
|---|---|---|
| taskWindow | initialize, notifyChanged, getTheme, editText, onThemeChanged | 保留主题、菜单、初始化和任务通知，绑定主进程批准的上下文 |
| taskWindow.windowControls | platform, getMaximized, minimize, toggleMaximize, close, onMaximizedChange | 保留；关闭独立窗不停止总账号 |
| taskWindow.accountData | getProjectTask, createProjectTask, updateProjectTask, deleteProjectTask, listProjectMembers, listProjectTaskAssignees, listProjectTaskActivities, addProjectTaskComment | 复用同一任务适配器；先核对项目、任务和窗口种类再发起业务请求 |
| taskWindow.accountData | uploadProjectTaskImage, readProjectTaskImage | 同一受控图片服务，授权失败不降级为直连文件地址 |
| taskWindow.accountData | resolveUserNames, listConversations, getContacts, openContactConversation, sendRichMessage | 仅用于受控选择与分享。只能发送当前任务的 entity_card，不能借机发送普通消息或访问任意账号 |
| mediaPreview | initialize, onChanged, getTheme, onThemeChanged, revealCurrent, copyCurrentImage | 只允许当前预览对象；换号、权限丢失、窗口关闭时终止读取，失效旧地址 |
| mediaPreview.windowControls | platform, getMaximized, minimize, toggleMaximize, close, onMaximizedChange | 保留，仅操作自己的窗口 |

清单不把 SDK 额外能力当作 Desktop 已有功能。桌面已有语音正文展示；在这组桥里没有独立的发送语音、实时转写、图片表情收藏接口。是否新增这些功能另行排期，不能把普通 Emoji 输入误算为图片表情实现。

## 5. 接入前的风险与验证单

P0 指可能造成错账号、丢数据、重复发送或安装包不可用，未通过不得切换；P1 指既有功能不等价，未解决不得面向现有用户发布。以下是接入风险，不代表已在正式安装包复现故障。

| 等级 | 风险与依据 | 应验证或补齐的行为 | 建议负责方 |
|---|---|---|---|
| P0 | 安装包无法解析 Worker、WASM 或 ws。`client/sdk/hosts/desktop-worker.ts:34`、`client/sdk/tests/electron-package.mjs:27` | 用正式包的导出入口，保留其相对目录；将 SDK 和可解析的 ws 一同放到真实资源目录。移走开发仓库依赖后仍能启动，路径含空格和中文也能用 | Desktop 构建 |
| P0 | 两套凭据轮换、同一账号双队列。`client/desktop/src/main/auth-controller.ts:151`、`client/sdk/hosts/common/accounts.ts:86` | 新模式禁止启动旧 AuthenticatedClient、RealtimeManager 和发件箱。模拟切换失败，确认只剩一个有效刷新者，不将旧回执交给新窗口 | Desktop Main + SDK |
| P0 | 旧发送键与 SDK 新任务身份不等价。`client/desktop/src/main/account/database/outgoing-message-repository.ts:359`、`client/sdk/typescript/messages.ts:140` | 旧 sending、failed、待发附件及名片回执丢失各做一组样本，未经核对不得发出任何补偿发送 | SDK + Desktop 聊天 |
| P0 | 退出时最后一次编辑尚在 IPC 路上，或替换账号时资源未回收。`client/desktop/src/main/index.ts:1031` | 主窗口输入后立刻关闭、退出、更新、强制销毁 Renderer 分别测试。正常退出等待已提交编辑写盘；异常退出只承诺已确认的持久化边界 | Desktop Main + Renderer |
| P0 | 媒体或任务窗口跨账号展示。`client/desktop/src/main/task-window-policy.ts:107`、`client/desktop/src/main/protocols/resource-protocols.ts:48` | 旧 targetId、跨窗资源键、非主框架、越权任务和撤权后的 Range 请求全部拒绝，不回退源地址 | Desktop Main |
| P1 | 本地搜索、话题关键词和附件分页。`client/desktop/src/main/account/conversation-manager.ts:434`、`client/sdk/typescript/history.ts:34` | topics.list 是服务端游标且没有 keyword，不能替换本地筛选。验证本地 parentId 列表覆盖范围；若不足先补 SDK 本地检索。附件改为游标或维护查询对应的游标索引；不以首屏过滤冒充全量 | SDK + Desktop 聊天 |
| P1 | 任务图片与项目操作。`client/desktop/src/main/account/project-task-manager.ts:238`、`client/sdk/core/src/business.rs:30` | request 是 JSON 白名单，没有通用 multipart 或临时读址路径。先用 attachments.upload 和 SDK 管理的读取验证无聊天引用的图片，核对任务权限、过期、内容类型和缓存清理。语义不等价则补受限业务文件能力，不允许复制令牌旁路 | SDK + Desktop 办公 |
| P1 | 文件流、待发视频、项目封面和用户导出。`client/sdk/hosts/desktop/resources.ts:61`、`client/sdk/core/src/attachments/pending.rs:12` | jiying-media 地址映射到账号与窗口绑定的短期标识；Range 末字节包含在内。流结束、失败、取消均归还句柄。exportTo 要求目标不存在且文件系统支持硬链接；不支持的卷需明确报错或设计受控另存方案。项目封面不伪装成用户头像 | Desktop Main + SDK |

## 6. 旧数据、灰度和回退

**默认入口现行策略：** 主进程启动时直接清理旧版专用目录，不提示、不迁移、不重发。下表和回退顺序只记录早期隔离试点方案，不适用于正式入口。清理后不能依赖旧库回退。

**隔离原则：** 原应用根目录是 `jiying-desktop-next`（`client/desktop/src/main/index.ts:80`），原库位于 `accounts/<旧账号键>/chat.sqlite`。旧键由服务器地址和用户 ID 派生，SDK 还绑定服务器 ID。不得重命名目录冒充 SDK 数据，不向旧库执行 SDK 迁移脚本。SDK 的 SQLite v7 兼容说明只针对已有 SDK 数据。

| 数据 | 推荐处理 | 切换前检查 |
|---|---|---|
| 旧会话与记住的表单 | 候选包隔离 userData 和系统登录信息，使用专用测试账号重新登录。正式切换保留原配置，不将旧密文交给 SDK 试解 | 恢复开关独立，登出、失效或移除后不得由旧启动逻辑重新登入 |
| 已确认历史、缓存、已读 | 由 SDK 按当前权限重建；旧库只保留，不跨库合并消息或推进已读 | 先验证云端可重建的范围，列出本机独有历史、过期附件及未提交已读；有保留要求时先经授权导出或暂缓该账号切换 |
| 原输入框文字和引用 | 旧草稿主要在运行中的页面内存；切换前提示保存或主动处理，不对已退出进程承诺恢复 | 确认无未处理编辑；验证新会话的 @、回复、Markdown、下一句和待核对恢复 |
| 旧待发、失败、结果未知、录屏原片 | 原环境核对消息和附件，未确认条目保留并阻止该账号自动切换。禁止导入为新 SDK 任务 | 分别核对原操作身份和聊天记录。不能证明未受理时不得再发；先处理临时录屏保存或放弃，不能在退出时假定仍可取回 |
| SDK 新产生的待发和草稿 | 只由匹配 SDK 版本接管 | 回退时保留 SDK 目录、暂停两边的自动发送，不将 SDK 数据反灌旧库 |

**回退顺序：** 停止新写入 → 等已接受的 IPC 和 SDK 写盘 → 记录未决数量与验证状态 → 关闭窗口订阅、句柄和管理器 → 确认旧实例已停止后才允许重启选定版本。没有新增写入的隔离试点可直接停用；已经写入的账号先核对队列和服务器状态，再决定是否回到旧版并重新登录。若不能确认关闭或存在不确定消息，停在只读或人工处理状态，禁止自动回滚并重发。任何旧数据删除都需另行确认。

## 7. 实施顺序与完成标准

每个阶段按单独变更审查。开发期可并存两份代码，**不可在同一账号上并行运行两套实现**。候选包在未通过全部必要功能前只给隔离测试使用。

| 阶段 | 交付范围与责任 | 进入下一阶段的条件 |
|---|---|---|
| D0 · 发行包验证 | 构建负责人：锁定 0.24.0 本地发行包与依赖；规划 electron-vite 外部模块、electron-builder 资源目录，提供独立候选标识和数据目录 | 真实 Electron Main 从打包产物加载 Worker、WASM、SQLite、ws 和系统安全存储；原用户目录零写入。至少一个真实目标系统验证后再开始主链路 |
| D1 · 账号与 IPC | Main：接入 owner、认证、实例代次、来源校验、退出屏障；保留原设置和第三方授权窗 | 专用账号登录、恢复、切换失败、过期、登出、重复退出可验证。SDK 路径不启动旧刷新、旧实时、旧写库和重试 |
| D2 · 只读聊天 | Main + Renderer：会话列表、未读、消息页、通讯录最小资料、搜索、定位和失权，禁用发送与自动已读 | 使用无历史待发的隔离账号。收信与断网重连不重复，跨缺口不前进，撤权后旧视图不可见；核实网络没有业务写入。隐藏按钮不是只读保证，SDK 恢复会自行调度既有待发 |
| D3 · 编辑与收发 | SDK + 聊天：草稿 IPC、普通/富消息、回复、提及、投票、回应、转发、重试、已读和话题写入 | 连续发送、快速切窗、回执不明、离线重启、两端同时收发、名片分享、转发部分失败均不重复；未确认消息不影响已读 |
| D4 · 资源与桌面交互 | Main：文件选择、图片/视频、头像、协议预览、缓存、另存、截图和录屏衔接 | 源文件删除后仍可重试；大视频拖动、取消、换号、清缓存不串图、不泄漏引用；截图不自动发送 |
| D5 · 目录与办公 | 各业务负责人：群与应用管理、个人资料、项目绑定、任务独立窗、评论和图片；UI、业务模型不重写 | 所有旧入口有对应契约；任务图端到端通过，跨任务请求被拒，写后刷新失败不重复创建，项目和任务不持有第二套凭据 |
| D6 · 候选验收与退役 | 测试 + 发布：通知、休眠、锁屏、托盘、更新、数据预检、回退演练和平台安装包 | 全部 P0/P1 有证据；内部试用 → 自愿小范围 → 默认。仅在回退和旧数据保留策略获确认后移除旧代码，不顺带删除用户文件 |

### 首批可直接拆分的工作项

1. **D0-1，发行物。** 修改范围限 Desktop 构建配置和准备脚本。用包内声明与导出入口，不导入 SDK 私有源码。示例布局：`resources/sdk/node_modules/@magicchat/client-sdk` 与同层 `ws`；通过资源目录中的 ESM 入口解析包。验证开发和打包两种路径、缺件明确失败，禁止回退到仓库目录。
2. **D0-2，隔离探针。** 在独立 Electron 应用目录内完成打开、写入测试草稿、释放、重开恢复，启动第二个同账号实例应被拒绝。确认安全存储不可用时不写明文，实际进程退出后锁释放。此项不动登录页，不连接生产账号。
3. **D1-1，账号最小闭环。** 对接现有 register-auth-ipc 的具名方法，建立新身份代次。重点处理 `restoreLastSession`、`connect`、`initialize` 与 `leaveRealtime` 的旧时序，不可把已启动的 Client 再启动一次。
4. **D2-1，首个用户可见里程碑。** 同一测试账号登录 → 显示真实会话列表 → 阅读一页 → 另一个账号发来消息 → 断网重连 → 退出重开。只读页面不推进已读；采集连接数、任务数、错误类别和订阅数，不记录凭据、消息正文、文件路径、私有链接或应用密钥。

### 验收证据与未决事项

| 验收组 | 建议沿用或补充的证据 |
|---|---|
| 自动化 | `client/sdk`：`npm run check:consumer`、`npm test`、`npm run test:electron`。`client/desktop`：`pnpm typecheck`、`pnpm test`、`pnpm test:release`、`pnpm build`。将既有断言迁移到真实 SDK 适配边界，不用删掉旧测试代替通过 |
| 账号与数据 | Desktop 的 account-startup、account-refresh、realtime-auth-cleanup；补 A→B→A 迟到回执、退出屏障、旧库零写入和本地未决阻断。SDK 对照 `client/sdk/tests/local-resources.test.mjs` |
| 聊天与文件 | bounded-message-window、chat-read-behavior、message-confirmation、forward-request、local-attachments、media-reveal；补双账号离线重启、草稿核对、Range、资源归还与撤权 |
| 窗口与办公 | task-window-policy、task-window-lifecycle、project-task-image、message-notification-policy；补独立窗销毁和旧账号资源访问拒绝 |
| 安装包 | 分平台执行 `pnpm pack:win`、`pnpm pack:mac`、`pnpm pack:linux`，对应 Windows x64 NSIS、macOS Universal、Linux x64/arm64 AppImage。分别验证干净环境安装、启动、休眠唤醒、升级和回退，不用 Node 模式通过替代图形应用验收 |

### D0 实测记录（2026-12-26）

**执行环境：** WSL2 / WSLg，Linux x64，Electron 43.2.0，electron-builder 26.15.3，SDK 0.24.0，ws 8.21.3。在 `client/desktop` 执行 `pnpm verify:sdk`；入口 `client/desktop/scripts/sdk-probe/run.mjs:32`。本次实际以 `DISPLAY=:0 node scripts/sdk-probe/run.mjs` 执行同一入口。与既有 `client/sdk/tests/electron-package.mjs:45` 的 Node 模式不同，这里要求 Electron 的 browser 进程，打包阶段同时断言 isPackaged 和 app.asar。

| 检查 | 结果和证据 |
|---|---|
| 发行物与打包 | 通过。使用本地 npm pack 发行物和锁定的 ws，独立应用标识 `chat.jiying.desktop.sdkprobe`，在仓库外含中文及空格的路径生成本机目录包。最初整目录复制漏掉 node_modules，改为显式复制入口、SDK 包和 ws 三项；核对目录清单无缺件。见 `client/desktop/scripts/sdk-probe/stage.mjs:69` |
| 开发与打包加载 | 通过。开发入口和真实 ASAR 主进程均启动 SDK Worker，加载本地 WASM、SQLite 和 ws。开发入口还验证了不支持加密和 Linux basic_text 时拒绝登录且不创建账号目录。见 `client/desktop/scripts/sdk-probe/main.mjs:130` |
| 安全存储 | 通过。仅本机回环模拟登录，临时 D-Bus 和 GNOME 密钥环返回 gnome_libsecret；加密记录不含两种测试令牌明文，账号摘要不暴露 session，新进程离线解密成功 |
| 账号锁与关闭 | 通过。同进程重复打开和另一个真实 Electron 进程竞争同一账号均得到 account_busy。不主动 flush 编辑器，等待管理器关闭后退出；新进程离线打开同一账号、恢复草稿且待发为空 |
| 缺件保护与回归 | 通过。仅在临时目录包移走 ws，不回退到开发环境。原有发布脚本 8 项测试通过。验证目录和合成账号在退出后清理 |

**不在本次结论内：** 正式应用仍使用原 AccountRuntime。未验证正式窗口、线上身份和消息、安装升级、系统签名，也未验证 Windows、macOS 及 Linux arm64；D0 不能代替 D6。正式构建接入时须沿用本次实测的资源布局和缺件检查。

### D1 实测记录（2026-12-26）

- **边界。** `client/desktop/electron.sdk.config.ts` 只构建独立入口，输出到 `test-results/sdk-accounts/out`。Main 使用 `client/desktop/src/main/sdk/main.ts:39` 校验窗口、主框架、页面地址和退出状态；预加载只给候选版暴露账号及登录壳所需的具名操作。正式版桥仍按第 4 节统计。候选入口不启动旧 AuthController、聊天 SQLite、旧刷新器和旧 WS。
- **生命周期。** `client/desktop/src/main/sdk/owner.ts:75` 持有管理器和当前绑定，登录和切换都分配新的 targetId。只恢复显式保存且服务器标识、地址与用户匹配的账号键。禁止猜最近账号；切换失败以管理器真实实例为准。登录失效、引擎或历史隔离故障收回旧页面。离线未验证身份启动不在此阶段开放。
- **界面。** 原登录页沿用认证方法。候选版额外提供 `auth.accounts.list`、`switchTo` 和 `onEnded`，只返回必要摘要或可公开的连接信息；原生会话凭据不交给 Renderer。记住表单仍用系统加密，第三方窗口使用临时分区，兑换交给 SDK。登录成功只显示账号页，尚无发消息和已读操作。
- **验证。** D1 专项类型检查和独立构建通过。`client/desktop/scripts/sdk-probe/verify-accounts.mjs:84` 在 WSLg 上用真实 BrowserWindow、预加载、临时密钥环和本机模拟服务，验证密码记忆、验证码、第三方临时 Cookie 单次兑换、双账号切换、退出不误登、跨进程恢复以及旧 targetId 拒绝。6 项账号生命周期单测及原有相关测试共 43 项通过；D0 目录包探针复验通过。
- **限制。** 最终桌面全量测试报告 839 通过、2 失败，均指向 screenshot-provider 套件（缺少 @chaitin/snapkit 及测试进程反序列化失败）。全工程类型检查也受 SnapKit 缺件影响，没有用假声明或删用例替代。未验证真实外部授权提供方、生产服务、Windows、macOS 或 D1 签名安装包。复现步骤见 `client/desktop/README.md` 的“SDK 账号候选版（D1）”。

### D2 实测记录（2026-12-26）

- **启动保护。** SDK 桌面账号选项 `requireEmptyQueue` 默认为关闭。候选版开启后，管理器在持有账号锁、完成离线初始化但尚未开启联网周期时，检查待发、失败队列以及隐藏会话的待报已读。命中时抛出 `pending_local_work`，不发送也不删除；它不是通用的只读授权。见 `client/sdk/hosts/common/accounts.ts:215`。
- **读取边界。** `client/desktop/src/shared/sdk-chat.ts:52` 只提供 start、stop、select、search 和 onChanged。Main 在 `client/desktop/src/main/sdk/chat-reader.ts:120` 管理当前账号、窗口和查询标识，向页面投影可见会话、已确认消息与连接状态。切换页面替换旧订阅；撤权时同时撤下父会话和子话题，清除相应历史与搜索结果，丢弃在途旧快照。
- **界面。** `client/desktop/src/renderer/features/chat/sdk-read-page.tsx:256` 复用候选登录与账号切换，按 SDK 排序展示会话、基础资料、摘要、置顶、免打扰与未读。消息按每页 40 条读取；检索使用本地游标，定位检查锚点并固定窗口，可回到最新。附件仅显示摘要，不开放下载、分享与编辑。
- **实测。** 候选版类型检查及构建通过；Desktop 108 个相关用例、SDK 58 个相关用例及消费者契约检查通过。`client/desktop/scripts/sdk-probe/read-fixture.mjs:96` 使用真实 Electron、SQLite、WS 和回环模拟服务，验证进入会话、双向翻页、从检索结果定位、收到实时消息、断线补拉、撤权清空。初始 3 条未读，浏览后仍为 3，实时和补拉各 1 条后为 5。验收服务未收到消息发送、已读或其他业务写入。
- **范围。** 只验证专用模拟账号和 Linux x64 候选构建，不等于线上授权、正式安装包或跨平台验收；未重新验证受 SnapKit 缺件影响的全工程套件。复现命令见 `client/desktop/README.md` 的“SDK 账号和只读聊天候选版”。

### D3 第一批：文字、草稿、投递与已读（2026-12-26）

- **显式选用。** 默认仍是 D2，保留启动前的存量任务检查，也没有写入 IPC。D3 使用 `jiying-desktop-sdk-messaging`，只由 SDK 恢复本目录下已受理的任务，不导入其他目录的数据。启动方式和注意事项见 `client/desktop/README.md`。
- **草稿。** `client/desktop/src/main/sdk/chat-writer.ts` 以账号、窗口、会话和查询标识校验请求；在可发送会话中，最新、历史和定位页均可编辑，历史页发送受理后回到最新。仅 Main 持有原始快照和核对标记，Renderer 每次编辑立即提交递增序号。送出时核对快照、权限、提及结构及原消息身份；普通提交通过 editor.send 入队。切换会话释放旧编辑器，关闭时等待预加载层交接和 SDK 关闭。异常杀进程仍不能保证最后一个未送达 Main 的输入。
- **队列。** 待发、等待重试和失败单独投影，按 clientMessageId 与已确认行去重，不伪造 seq。只允许对当前会话本人可见的失败行，以 localId 和 clientMessageId 双重核对后执行 retry。结果未知只显示核对操作，不重放。
- **已读。** `client/desktop/src/renderer/features/chat/sdk-composer.tsx` 根据可见区域、窗口焦点和页面可见性报告最新确认行。Main 复核前台、最新页、权限、未读水位和缺口，不接受任意序号或待发气泡。无发送权限的会话不开放输入。
- **验证。** 候选版类型与构建、Desktop 168 项及 SDK 23 项专项测试通过。真实 Electron 配本机回环服务验证群成员提及、Markdown、引用、首次拒收后原键重试、服务暂时不可用时重启续发、下一句草稿恢复、历史页不标已读和返回最新后的已读同步。相同构建另跑 D2 验收，确认无发送和已读写入。未连接生产服务或真实账号，未验证跨平台安装包；未重跑受 SnapKit 缺件影响的全工程检查。

### D3 第二批：消息操作与富消息（2026-12-26）

- **操作范围。** `client/desktop/src/main/sdk/chat-actions.ts:92` 按当前账号、主窗、会话、最新查询和可见行验证目标。消息页只投影必要的回应、选项和图表数据。未确认、已撤回、虚拟或不支持的消息不作为普通操作源。原有 D2 入口不注册写入通道。
- **撤回与重编。** `client/desktop/src/main/sdk/chat-actions.ts:195` 仅使用本人撤回回执授权的 editable_body，在 Main 中限当前会话页持有。原消息已撤回且编辑器为空时可恢复一次；离页后不保留这份授权，不从聊天库还原已撤回原文。
- **富消息。** `client/desktop/src/renderer/features/chat/sdk-message-tools.tsx:64` 复用投票和图表表单，名片限定本人、当前群及当前页可见实体。使用 SDK 单独提交和待核对保护，保留文字草稿；失败只重试原本地任务。此阶段不包括任务独立窗口中的卡片分享。
- **转发和话题。** `client/desktop/src/main/sdk/chat-actions.ts:295` 为每次转发生成操作键；部分失败仅保留失败目标的重试许可，已确认但尚待同步的目标不重发。话题创建校验源消息，参与与归档重新读取话题详情并复核权限；命令成功但回读失败只提示等待同步。
- **验收边界。** 候选版类型与构建通过；Desktop 153 项、SDK 23 项相关测试通过。`client/desktop/scripts/sdk-probe/action-fixture.mjs:157` 使用真实 Electron 主窗口、预加载、SDK 与本机模拟服务验证投票、图表、名片、回应与取消、单条与合并转发、失败目标原键重试、撤回重编不重发、话题创建与参与及归档，D2 另行复验无业务写入。没有进行线上账号或双真机互发、安装包签名、全平台验收，也未重新运行受 SnapKit 缺件影响的全工程检查。

### D4：附件、多媒体和桌面交互（2026-12-26）

- **使用入口。** 仅收发候选版注册媒体通道。`client/desktop/src/main/sdk/media-host.ts:86` 校验主窗或独立预览窗的来源，预览使用独立的非持久化 Electron Session。预览仅开放当前资源、主题、窗口控制、图片复制和另存，不暴露账号、SDK 实例、本地路径或任意文件查询。
- **发送与重试。** `client/desktop/src/main/sdk/media-selection.ts:63` 将选择绑定到当前会话和编辑生命周期，导入只接收受限字节。外部源文件在暂存前复核身份，普通文件、图片、视频和语音经 `client/desktop/src/main/sdk/chat-writer.ts:241` 调用 SDK 入队。保留文字，成功后仅消费本次引用。已受理文件不再依赖原件，重试使用原任务；结果未知进入核对，不因清理失败重新提交。
- **访问与释放。** `client/desktop/src/main/sdk/media-store.ts:52` 分别持有当前页和独立预览的 SDK 句柄，按可见消息、本人待发或会话头像签发随机访问键。不同窗口不能互用地址；只提供受限媒体流，Range 包含末字节。普通文件不作为网页打开。最后一名等待者取消时中止共享下载。撤回、失权、换页、换号、关闭和退出会撤销相关访问；空闲缓存清理跳过使用中的资源。另存调用 SDK 独占发布，不覆盖已有目标。
- **采集。** `client/desktop/src/renderer/features/chat/sdk-media-send.tsx:86` 提供文件确认、语音和可选采集入口。截图只交付剪贴板。录屏必须经原生预览“去发送”和原会话二次确认；取消或撤销后不自动发送。候选构建将截图提供器作为独立入口，未安装指定版本时不启用原生采集。
- **实测。** 候选类型与构建、D0 打包/密钥环验证、D2 只读无写入和 D3 收发回归通过。`client/desktop/scripts/sdk-probe/media-fixture.mjs:101` 在 WSLg 真实 Electron 窗口使用回环服务，覆盖合成头像、慢下载取消、缓存释放和重新下载、跨窗拒绝、独立预览与另存回读、拒绝覆盖、删除源文件后同键重试、粘贴图片保留草稿、超过 8 MiB 的合成 WebM 拖入与播放跳转、末段读取、静音轨录制和播放、离开账号关闭视频窗。Desktop 专项 74 项、截图录屏模拟 30 项、SDK 资源专项 31 项通过。模拟套件使用 `--test-isolation=none` 避开本机 Node 子进程报告反序列化错误，排除真实绑定加载用例。
- **未验收。** 本机缺少 SnapKit 0.5.0 原生包，未执行真实截屏、录屏、系统剪贴板及麦克风读写，文件对话框由测试替身选择临时路径。未验证多平台签名安装包、生产账号及全工程套件。D4 使用方法及限额见 `client/desktop/README.md`。

### D5：通讯录、个人资料与项目任务（2026-12-27）

- **目录与权限。** `client/desktop/src/main/sdk/directory.ts:112` 使用已绑定的同一 SDK 实例。联系人、应用与群组来自通讯录，不从聊天历史拼出目录。群命令在提交前复核群角色和目标成员。应用管理列表只投影普通字段，查看或轮换密钥需要先确认该应用属于当前账号；密钥不进入广播、目录及测试输出。个人资料复用桌面昵称和头像编辑器。
- **项目请求。** 后续已迁往 `client/desktop/src/main/business/projects.ts`，复用桌面项目列表、任务筛选、表单校验和响应模型。应用自己管理路由、游标及多标签。成员姓名通过 SDK 资料解析，不建立第二套登录或刷新机制。关联命令与回读分开，后者失败不重新提交写入。
- **窗口边界。** `client/desktop/src/main/business/task-host.ts` 按主框架、窗口所属分区、账号、项目和任务检查操作。任务卡片只能分享当前任务；图片只允许本窗口上传或已获授权正文、活动中引用的文件。上传校验格式和大小，下载复核上下文，读取结束归还 SDK 句柄。离开账号销毁任务与项目窗口，旧窗口不能沿用新账号的权限。
- **验收。** `client/desktop/scripts/sdk-probe/office-fixture.mjs:166` 使用真实 Electron 窗口和本机回环服务验证个人昵称及重登、按目录发起私聊、群主名单、应用管理和显式查看凭据；项目关联成功后故意令下一次读取失败，再刷新确认只写一次。独立项目和任务窗验收覆盖创建通知、修改、评论、活动、合成图片上传和读取、当前任务名片、拒绝跨任务请求及换号销毁。同一候选构建复测 D2 无办公入口且无业务写入，D3/D4 收发与媒体回归通过。候选类型、构建和格式检查通过；Desktop 71 项既有回归、4 项新增专项及 SDK 37 项相关用例通过。
- **边界。** 以上不是生产服务器或全平台安装包验收。群解散、应用删除、真实密钥轮换等高影响操作未在真实账号上执行。D4 原生设备、跨平台权限、全量接口对照及发布回退仍须单独核验。正式版入口、原账号库和旧待发队列未切换或迁移。

### D6：桌面行为、目录包与只读回退（2026-12-27）

| 检查项 | 结果和证据 | 不包含的范围 |
| --- | --- | --- |
| 通知 | `client/desktop/src/main/sdk/reminders.ts:26` 按活跃账号接收 SDK 事件。对消息身份去重，在展示和点击时复核会话可见性、已读与撤回；处理前台抑制、摘要偏好及换号清理。 | 真实系统通知中心、声音和点击激活仍需实机核对。 |
| 托盘与电源 | `client/desktop/src/main/sdk/desktop-host.ts:43` 支持显式选择保留托盘，默认关窗退出。无托盘不隐藏主窗。锁屏、休眠与用户会话失活分别计入限制，唤醒时恢复 SDK 网络但不越过锁屏限制。 | 托盘测试为替身，电源事件在隔离 Electron 内合成；没有操作宿主机锁屏、休眠或设备。 |
| 目录包 | `client/desktop/scripts/sdk-probe/stage.mjs:59` 使用实际 SDK 发行内容及 ws，完整主进程、预加载、渲染页面和托盘资源进入 ASAR。`client/desktop/src/main/sdk/main.ts:43` 识别包内验收标记，强制使用隔离目录与回环服务。中文及空格路径的 Linux x64 目录包已运行 D1～D5 主流程。D0 的缺少 ws 拒绝启动、密钥环和互斥探针另行通过。 | 未签名、未生成分发安装程序，未上传。Windows、macOS 及其他架构未验收。 |
| 更新 | 候选版保持与正式更新源隔离。真实窗口确认未导出检查、下载、安装和重启安装接口。现有更新策略、元数据校验、下载及安装分支使用模拟输入回归。 | 没有访问正式更新源，未做真实安装或降级。 |
| 离线预检 | `client/desktop/scripts/sdk-probe/preflight.mjs:18` 只读显式停机快照的临时副本。统计旧版未决发送、未报已读、SDK 待发、草稿与待核对标记；未合并日志、损坏或无法识别的库一律要求人工核对。 | 未遍历真实用户目录；未判定历史能否云端重建、内存草稿及本地独有文件的完整性。 |
| 回退演练 | `client/desktop/scripts/sdk-probe/preflight.mjs:72` 在临时收发账号有待发及草稿时正常退出。合成旧库另含失败消息、发送中的视频和未报已读。启动空白 D2 只读目录，两份样本库逐字节未变，回环服务没有收到新增请求。明确恢复原收发目录后，只续发原任务，沿用原消息键，保留下一句草稿。 | 这是隔离只读回退，不是旧版应用接管 SDK 数据，未执行真实用户降级。 |

**本轮检查。** 候选类型、构建、完整目录包及 D2 无业务写入回归通过。Desktop 更新与通知 52 项、托盘替身 2 项、生命周期及候选业务 44 项，另有发布清单和事务 8 项、SDK 实时与投递 21 项通过。完整 Desktop 类型检查未通过：`client/desktop/src/main/screenshot-provider.ts:4` 缺少 `@chaitin/snapkit` 及其声明，并导致截图录屏测试的参数类型无法推断。不能用候选版检查替代完整工程验收。

**正式切换前的阻断项：**

1. 补齐锁定的原生组件，在目标设备实测截图、录屏、麦克风、文件对话框、通知、托盘、锁屏及休眠；重跑全工程检查和平台签名安装验收。
2. 对照上文 P0/P1 逐项补齐证据，包括异常进程终止、旧版未决任务、本地独有历史和文件、项目封面与历史检索范围。指定首个试用平台、更新渠道和回退版本。
3. 验证默认入口清理旧版数据后重新登录，不迁移、不重发，且候选与隔离验收入口不触发清理。

### D7：默认 SDK 运行时与桌面工作区

- **默认启动。** `client/desktop/electron.vite.config.ts:27` 显式指定 `src/main/sdk/main.ts`，正式启动不依赖 `--sdk-messaging`。`src/main/sdk/main.ts:51` 区分默认收发、独立候选和隔离验证。原主进程源码及相关回归样本保留，但默认构建已不实例化旧 AuthController、AccountRuntime、AuthenticatedClient、RealtimeManager 或旧聊天库。SDK 发行物缺失时构建或启动失败，不回落到旧队列。
- **工作区。** `client/desktop/src/renderer/features/chat/sdk-read-page.tsx` 的 `Workspace` 使用原桌面主导航和会话侧栏。收发版通过 `sdk-display-model.ts` 和 `sdk-conversation.tsx` 接回原版列表、输入框、菜单和弹层，SDK 仍负责草稿、队列、权限和资源。旧 ChatPage 仅用于样式预览和隔离对照，不启动旧业务运行时。
- **补齐能力。** `client/desktop/src/main/sdk/conversation-tools.ts:12` 管理会话状态、在线与输入订阅、回应名单、文件与话题游标、云搜索、内置与个人表情和缓存统计。窗口只获取显示字段，主进程校验视图、目标会话和可用表情。切页和退出释放订阅，输入状态失焦停止。
- **构建与系统。** `client/desktop/scripts/prepare-sdk.mjs` 用本地已构建的 0.24.0 发行内容准备 Worker、WASM、类型声明和 ws。`client/desktop/electron-builder.yml:19` 显式放到 ASAR 外。`client/desktop/src/main/sdk/platform.ts:18` 承接快捷键、存储、系统信息和更新。隔离测试和候选包不使用正式更新源。macOS 重启安装要先完成写入和 SDK 关闭，关闭失败不主动触发安装。
- **数据边界。** 正式版使用 `jiying-desktop-sdk`，启动时直接清理同级旧版专用目录 `jiying-desktop-next`，不弹窗、不迁移或重发。发现旧版单实例锁或清理失败时留待下次启动重试。候选与隔离验证入口不执行清理。验证只使用临时账号、合成文件和本机服务。
- **本机结果。** Desktop 全工程和 SDK 候选类型检查通过。回归分组执行：862 项常规、31 项截图录屏（含原生绑定加载）及另 8 项发布脚本测试通过。默认构建检查未找到旧运行时初始化；按 `client/desktop/package.json:34` 对应的本地构建及验证命令，不传收发开关，验证登录、收发、会话菜单、云端检索、表情收藏发送、媒体、项目任务、关窗等待、只读回退与重启。独立 D2 无业务写入。另在临时副本按正式 Linux x64 打包配置核对了 Worker、WASM、ws、SnapKit 目标绑定及更新器布局。目录包仅供验证，不是签名安装包。
- **发布流水线。** `.github/workflows/desktop-release.yml` 在 Desktop 类型检查前构建并验证 SDK，再将 `client/sdk/dist` 封装为同次运行的中间制品。四个打包任务解包前均核对质量检查任务提供的 SHA-256，最终发布只收集 `desktop-*` 制品。本机已离线验证源码构建、消费端类型、10 项资源测试、正常恢复和损坏包拒绝；未触发远端工作流。正式发布前还要补验真实设备、托盘、更新、Windows/macOS 安装及旧版真实数据回退。

#### D7 补充验收：通讯录、合并转发、项目封面（2026-12-28）

- **在线状态。** `client/desktop/src/main/sdk/directory.ts` 在已授权目录内按视图订阅可见用户、应用和选中项，单视图最多 64 项。`presence.watch` 区分在线、离线和未知；在线事件独立更新，不触发整页重载。离页、刷新移除、换号时取消对应订阅。
- **聊天记录。** `client/desktop/src/main/sdk/media-index.ts` 只为收发版当前页已确认、未撤回的父记录投影子项。沿用 SDK 的 5 层和 50 条叶消息限制。卡片和链接只展示文本，不转发原始地址。附件按父消息与嵌套位置签发独立访问键，撤回会关闭对应详情和预览，同文件的其他可见消息不受影响。D2 和搜索只交付摘要。
- **项目封面。** `client/desktop/src/main/business/projects.ts` 在完整项目快照通过校验后分配封面键。个人项目使用当前用户头像；普通项目由应用层 `project-cover.ts` 读取，限制为 1 MiB、20 秒，校验 WebP 文件头，不发凭据、不跟随重定向。损坏封面回退为图标，不撤销任务权限。切换账号、取消请求、换图或项目移除后不再交付旧图。使用旧版同号 SDK 构建物时须先重建 `client/sdk`。
- **结果。** Desktop 正式及候选类型检查、消费端类型检查通过。Desktop 常规 867 项、采集与原生绑定 31 项、发布脚本 8 项、SDK 相关 62 项通过。Linux x64 Electron 43.2.0 默认未打包入口、默认 ASAR 隔离目录包和独立 D2 均通过回环验证。WSLg 曾在已读检查时丢失原生焦点，验收脚本改为等待实际窗口焦点，未放宽正式已读条件。测试使用合成账号和文件，未验证生产对象存储、真实采集或签名安装。

#### D7 界面还原与对照（2026-12-28）

- 基准为 `316a6191` 的 Desktop 渲染源码。收发版复用原来的 `ChatHeader`、`MessageList`、`MessageComposer`、多选工具栏、转发及文件/媒体确认框、`ContactsPage`、`ProjectsPage`。账号管理和缓存工具收进用户菜单，普通项目的额外群关联操作放在右键菜单。
- 在 `client/desktop` 执行 `DISPLAY=:0 node scripts/sdk-probe/ui-compare.mjs 316a6191`。同一 Electron、相同合成数据、缩放 1，等待字体和界面稳定后截图。浅色 1080 × 760、深色 920 × 640，分别比较聊天窗口、消息右键菜单、回复框、多选、转发窗口、联系人详情及项目列表。14 组完整画面均为 0 像素差异。脚本只导出 Git 基准到临时目录，不切换分支。
- 真实回环测试覆盖输入换行、动态提及、右键回复、多选与单条转发、部分失败重试、滚动历史、原版群设置、粘贴图片及回车确认、文件/视频发送和独立预览、项目撤权。原生窗口与渲染焦点先后到达时重新检查当前末行；权限、可见性、会话水位与历史缺口检查保留。
- 只对固定场景作像素一致性结论。SDK 附件按需读取、录屏原件保护、发送结果待核对、账号切换、应用密钥和历史查询仍有专用控件；未逐项比对所有弹层或 Windows、macOS 系统交互。D2 保留独立只读界面。

### 办公业务与聊天内核分离（2026-12-28）

- **应用拥有业务规则。** Desktop 使用 `src/main/business/project-api.ts` 核准方法、路径、UUID、分页和多值筛选，校验服务端信封和整数；Web 使用同源 Cookie；Mobile 原生应用桥只开放项目列表和详情。聊天内核不再接受任何项目、任务、文档或关联命令。消息里的实体卡片只用于聊天协议兼容。
- **只借用授权。** Main 在账号管理器创建时注入应用规则，专用端口绑定具体 Client 和联网周期。与 IM 共用 Worker 的身份校验、轮换和凭据落盘，认证失效通知同一内核。未注册和 D2 均不能开启。窗口无任意请求入口；应用写入不进 IM 发件箱，丢失回执须先核对。
- **撤权与迟到回执。** 窗口请求绑定当时的任务授权对象。正常刷新更新可见成员，不替换授权；确认失权后移除对象。即使之后重新授权同一任务，旧的详情、成员补全和编辑回执也不能恢复旧权限。分享卡片在发送前再次检查授权。
- **回归入口。** `client/sdk/tests/business.test.mjs` 验证所有旧路径在联网前被拒绝，`tests/auth.test.mjs` 验证并发轮换、离线和旧实例隔离。运行 `SDK_DESKTOP_TEST=1 node tests/server/run.mjs` 对接应用层的双账号任务验收。更新时请重新生成各端配套产物，包括包含新 WASM 的 AAR 和 XCFramework。
- **本机验收。** Desktop 常规 874 项、模拟采集和绑定 31 项、发布脚本 8 项通过；SDK 220 项、Rust 内核 15 项、原生引擎 6 项以及 Electron 发行包加载测试通过。Web 691 项、Mobile 674 项通过。Linux x64 ASAR 目录包、独立 D2、14 组界面对照、Chromium Worker 及 Go 内存服务双账号联调通过。Android 两个 ABI 和 iOS 三个目标均已核对嵌入的新内核，Android 桥通过编译。未做 Xcode 编译、真机验证或签名发布。
