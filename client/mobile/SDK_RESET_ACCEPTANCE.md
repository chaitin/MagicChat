# 即应候选版 02｜旧数据重置验收与旧架构依赖审查

**结论：本地专项和 Android 独立验收包的覆盖安装均已通过。** 本次仅在魅族手机的「重置验收」沙箱内处理合成数据，没有修改正式版、候选版或旧业务代码。正式版原地升级仍未验证。以下源码路径相对 `client/mobile/`。

## 一、真机如何验收

请认准 **「重置验收」**（`cloud.baizhi.chat.resetlab`），不是之前的「迁移演练」、候选版或正式版。三个测试包为同一应用的三个版本，统一使用本批独立测试证书，不申请权限、不接入网络、不要求登录。只在此应用内确认清理。

| 顺序 | 操作 | 通过标准 |
|---|---|---|
| 01 · Seed | 安装并打开，记录 8 位样本编号。 | 「样本已就绪」。旧库包含 3 个合成账号、14 条消息、5 份本地附件；另有新版草稿、待发及保护样本。 |
| 02 · Interrupt | 覆盖安装并打开。点「清理样本并模拟中断」，先选「取消」。再次点击并选「确认清理」。 | 先显示「取消保护通过」，再显示「已按计划中断」。此时旧凭据和索引已移除，旧库与旧附件仍在。**中断是预设验收点，不是崩溃。** |
| 03 · Resume | 覆盖安装并打开，确认「发现未完成的清理」。点击按钮后先取消，再按提示确认继续。 | 先显示「重试已取消」，最后显示「重置核验通过」。旧库及旧附件已清除，新版数据、服务器和主题保持原样。 |

三步的编号必须一致。中途不要卸载、清除数据、跳步或换用其他批次。若出现「已停止」、编号变动或系统要求卸载，请停下并保留现场。测试包不携带真实凭据，不能用于清理其他应用。

## 二、本轮验证证据

验收包直接编译候选版的 `modules/magicchat-sdk/android/src/main/java/cloud/baizhi/sdk/LegacyReset.java:80` 和同目录 `AndroidLegacyStorage.java:29`。故障注入只在验收宿主里发生，不改生产清理器。01 携带旧版 SQLite v7、RKStorage v1、缓存文件，以及真实 SDK 离线生成的含草稿和待发任务的数据库。02 和 03 只携带校验清单，不会重新创建旧样本。

| 检查 | 本地结果 |
|---|---|
| 从签名 APK 提取测试资产，独立 JVM 进程执行 | 9 次正向流程通过，涵盖取消、断点留存、显式重试、再次打开及完成防重。 |
| 负向序列 | 4 次进程调用，包含 1 次重新建样本；缺 01、跳过 02、保护文件损坏这 3 项均被阻断。 |
| 删除与保护范围 | 旧索引 5 项移除，保留服务器、主题、SDK 恢复与复核键 4 项。旧库、旁文件及专用缓存目录不再存在。SDK 库和同名附件按字节不变，复查仍有 1 份草稿、1 条未发送任务。 |
| 清理器独立故障探针 | 连续两次提交失败未放行，确认重试后通过；相似文件名、目录链接和无关偏好受到保护。 |
| APK 核验 | 版本码 1、2、3；v2 / v3 签名一致。无权限声明、服务、广播接收器或内容提供者，已禁用备份。 |

### Android 真机实测 · 2026-12-23

三次均核对设备端安装包摘要、应用主窗口和页面固定标志，三个版本的样本编号一致。中途没有卸载或清除应用数据。

| 版本 | 实测结果 |
|---|---|
| 01 | 旧版样本就绪，确认 3 个合成账号、14 条消息和 5 份旧附件。 |
| 02 | 首次取消后显示「取消保护通过」。确认后显示「已按计划中断」，旧索引和模拟凭据已移除，旧库和附件仍在，未提前放行。 |
| 03 | 覆盖安装后识别原断点。取消重试后未继续删除，再次确认后显示「重置核验通过」。旧库、旧附件和旧键清除，服务器、主题及新版数据库和附件校验通过。完成标志阻止再次清理。 |

**验证边界**：桌面用真实 SQLite 和偏好模型；手机用 Android SQLite、SharedPreferences 和应用私有目录，检查结果来自独立验收应用的内部断言。中断是主动注入的故障，防重由 03 在同一进程重新创建控制器验证，不代表真机强杀或掉电测试。没有对正式应用执行覆盖升级、真实凭据清理或业务收发测试。下一步可先拆分共用组件、隔离旧导入；其他平台仍在使用的实现不能整目录删除。

复现入口：在有本地 SDK 产物、JDK 17、Android SDK 36、Node、SQLite CLI 的 Linux 环境中，从 `client/mobile` 运行 `python3 -B scripts/migration/reset-lab/build.py`。需设置 `ANDROID_HOME`。脚本不覆盖现有 `builds/reset-lab-02/`，不同构建批次的签名不能混用。

## 三、旧架构依赖审查

审查基线为候选版 02，Build 36；APK SHA-256：`d7e0836c9d7016a9e54c998a09b7316957337da88116996dad5280de354bb4a9`。实际 JS 与构建映射对应，映射内的 503 个 `src/` 文件与当前工作区逐一相符。对去除类型后的应用内导入去重，得到 1,560 条边；36 个路由源文件中，19 个使用 `sessionRoute`，2 个使用 `signedInAccountRoute`。唯一未在该发布映射命中的内部导入是 `src/features/auth/login-screen.tsx:15` 的开发专用调试面板。**打入包、挂载组件、执行业务请求是三件不同的事。**

### Android 已隔离，但仍由其他入口引用

- `src/config/sdk-mode.ts:13`、`src/providers/app-providers.tsx:32`：Android 正式身份和独立候选先通过重置门控，再进入 SDK。旧认证注册仅在 `src/data/auth/account-runtime-instance.ts:11` 的旧模式分支；旧推送、实时和数据 Provider 未随 SDK 业务树挂载。
- `src/navigation/runtime-route.tsx:6`、`src/app/(app)/_layout.tsx:9`：iOS、Web 仍依赖普通路由或旧认证。候选包静态图中，旧认证 Provider 有 39 个直接导入者、旧数据 Provider 有 21 个；旧实时客户端的直接导入者是旧实时 Provider。不能因 Android 不挂载就全局删除。
- `src/providers/server-provider.tsx:12`、`:173`、`:227`：SDK 模式跳过旧清理分支，但静态导入消息与资源入口。`src/data/messages/message-manager.ts:66` 在模块顶层创建旧管理器。`src/data/query/index.ts:7` 也将查询客户端工厂与旧联系人、会话和项目管理器放在同一文件。这些引用会把旧模块带进构建，不等于运行了第二套同步。

### 不能整目录删除的实际共用能力

| 能力 | 代表性消费者 | 处理建议 |
|---|---|---|
| 登录和名片界面 | `src/features/auth/sdk-login-form.tsx:3` 引用 `login-form.tsx:359` 的字段组件；`src/features/contacts/directory/directory-profile.tsx:202` 使用 `NamecardItem` | 先单独提取纯界面，避免旁带旧凭据读取、旧登录 Hook 和 `useAuth`。 |
| 消息和项目转换 | `src/features/conversation/history/history.ts:150`、`src/features/projects/sdk-projects.ts:30` | 保留协议转换与未知消息兼容；先迁出旧 API 目录，再考虑删除旧请求层。 |
| 图片、附件和用户头像 | `src/features/conversation/composer/message-upload-picker.ts:134`、`src/features/conversation/attachments/use-attachments.ts:143`、`src/features/me/profile-view.tsx:66` | 保留图片处理、系统打开文件及头像准备，不与旧缓存下载器一起删除。 |
| 语音转写和连接提示 | `src/features/conversation/voice/use-voice-message-recorder.ts:291`、`src/components/navigation/connection-title.tsx:5` | 语音仍使用转写客户端并注入 SDK 套接字，区别于旧业务 WS。连接标题先拆开旧上下文依赖。 |
| 身份和网络约束 | `src/adapters/sdk/target.ts:3`、`src/navigation/send-target.ts:13` | 保留 HTTPS 和目标校验、按用户隔离的导航标识，不能随旧认证整删。 |

### 建议顺序与停止条件

1. **先拆共用代码，保持行为不变**：登录字段、名片行、查询客户端工厂、服务器旧清理回调。复查 Android 映射中是否切断相应旧导入路径，并跑登录、服务器编辑、名片和账号隔离测试。
2. **按平台隔离旧容器**：移除 Android 对旧页面和 Provider 的静态依赖；iOS、Web 必须有自己的保留路径。核对所有双路由、冷启动及失效重登。未验收的平台不删除旧实现。
3. **最后退役旧实现**：只有运行时、测试、脚本和其他平台都不再需要时，才移除旧认证、消息管理、实时、SQLite 和缓存。`src/application/migration/account-handoff.ts` 与 `src/data/database/handoff-journal.ts` 仍被历史演练引用，虽不在候选发布映射里，也应单独决定是否归档；删除它们不会直接减少本版业务包体。
4. **单独保留升级保护**：`src/features/bootstrap/sdk-reset-gate.tsx:11`、原生重置控制器和适配器不是旧业务。仍允许旧用户跨版本升级时不能删。真机演练、正式升级验证或平台替代未完成前，不批准大范围删除。
