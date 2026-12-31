# 即应 · 新桌面客户端

共享客户端逻辑位于 `client/sdk`，开发和构建命令会先生成同版本 WASM 与 TypeScript。需安装 Rust stable 及 `wasm32-unknown-unknown` target；原生移动构建还需对应平台 Rust target。统一接口、账号与平台边界见[客户端 SDK 接入](../../docs/clients/integrations.md)。


**Electron 桌面客户端**位于 `client/desktop/`，与移动客户端独立。

## 启动

默认开发和打包入口均使用 Client SDK 0.24.0，不再需要收发开关。环境：Node.js 24+、pnpm 11+、npm、tar。Linux 桌面运行需要图形会话和 Electron 所需的系统库。首次从源码构建 SDK 还需要 Rust 和 `wasm32-unknown-unknown` 目标。

```bash
cd client/sdk
npm ci
npm run build
cd ../desktop
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm dev` 会先调用 Electron 官方 `install-electron` 检查运行时：已安装时直接启动，缺失时下载与依赖版本匹配的二进制。Electron 43 的 npm 包没有自动安装运行时的 postinstall；仅完成 `pnpm install` 并不代表桌面二进制已就绪。

如果默认 GitHub 下载源无法访问，可在当前命令临时使用镜像补装（保留 npm 包内的校验和验证，不改全局 npm 源）：

```bash
# Linux / macOS / WSL
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ pnpm setup:electron
pnpm dev
```

也可执行 `pnpm setup:electron` 单独准备运行时。不要通过删除锁文件、伪造 `path.txt` 或关闭沙箱来处理 `Electron uninstall`。

只想先看样式，也可以启动浏览器预览：

```bash
pnpm dev:web
```

打开终端输出的 `http://127.0.0.1:20110`。桌面开发与浏览器预览使用同一个固定端口，不要同时运行；浏览器模式没有 Electron 的系统原生标题栏。

## 桌面版发布

**发布前置条件：** `client/sdk/dist` 不随 Git 检出。`desktop-release.yml` 在质量检查阶段用 Rust 1.90.0 构建一次 SDK，执行消费端类型检查和本地资源测试。各平台下载同一份发行物，核对 SHA-256 后才解包构建；SDK 中间包不进入公开发布清单。手动构建仍须先在 `client/sdk` 执行 `npm ci` 和 `npm run build`，仅安装 Desktop 依赖不会生成 WASM。`electron.vite.config.ts` 在主进程构建前调用 `scripts/prepare-sdk.mjs`，离线校验并暂存发行包。

推送 `desktop/<标识>` 标签后，CI 构建 Windows x64 NSIS、Linux x64/arm64 AppImage、macOS universal DMG 和 ZIP，并生成 Windows/macOS 更新元数据（`latest.yml`、`latest-mac.yml`）及两份 blockmap。发布计划会校验产物和元数据中的版本、大小、SHA-512，然后通过 GitHub Release Draft 事务发布。macOS 构建需要 Developer ID 证书与 Apple 公证凭据；缺失时发布失败，不会上传未签名的 DMG/ZIP。Windows 当前仍是未签名的预览包。

安装包的版本及更新 build ID 来自 `package.json` 的 `version` 和 `buildId`，而非标签名称；发新版时两者必须同时递增（自动更新器按 SemVer 比较）。应用内更新读取官网的 `releases/version.json`；GitHub Release 不会自动上传官网静态文件或修改官网清单。需先把安装包、blockmap 和更新元数据放在对应的官网发布目录并核对可下载，再最后更新 `version.json`。旧客户端仍只读取清单中的 `url`。

## 当前内容

- Windows 正式版有非免打扰的未读消息时，将鼠标停在托盘图标上可查看未读会话和数量，不显示正文、不标记已读。单击某一行打开会话；「取消闪动」只暂停本次托盘和任务栏提醒，下一条新未读消息会恢复闪动。
- 仅恢复明确记住的 SDK 账号；没有可恢复账号时显示服务器选择页，不自动导入旧版登录。
- 邮箱验证码（8 位）/密码登录，根据服务端能力显示可用方式；默认优先验证码，登录方式使用官方 shadcn Tabs。
- 登录页左上方提供“切换服务器”按钮，可退回服务器选择页；两个入口页底部显示“当前系统由即应 Chat驱动”，官网链接通过受限 IPC 在系统浏览器打开；服务端控制验证码重发倒计时，支持 Retry-After、连接失败重试和 Enter 提交。
- 原生 Bearer 认证（1 小时访问凭据、90 天闲置/365 天绝对期限的轮换刷新凭据）、系统安全存储、重启恢复登录与跨服务器隔离；仅第三方 OAuth 跳转临时使用 Cookie。
- 正式版登录后进入 SDK 工作区。头像菜单提供个人资料、退出登录和关闭即应，常规设置在左下角。会话右键菜单支持置顶、免打扰和隐藏。会话顶部可打开附件列表和话题列表；在输入框的表情面板中可发送、收藏或上传表情。直聊和应用会话可显示对方在线及输入状态。
- 基于官方 shadcn `sidebar-13` block 的设置对话框集中提供浅色/深色主题、服务器配置与关于信息；服务器页支持新增、查看、编辑、删除和可用性检测；全界面统一使用 Hugeicons 免费图标集。
- 减少动态效果支持、键盘焦点、小窗口滚动。
- 全界面使用内置 MiSans Regular/Medium/Bold 原始 WOFF2，不依赖系统字体或外部字体 CDN；代码块继续使用 JetBrains Mono。MiSans 来源和文件哈希见 `THIRD_PARTY_NOTICES.md`，发布前需核对字体分发授权。
- 默认窗口 1080 × 760，最小窗口 760 × 560（逻辑像素），沿用桌面标题栏、主导航、会话侧栏、个人资料、项目和任务组件。

正式 SDK 入口使用 `jiying-desktop-sdk`。启动时自动删除同级旧版专用目录 `jiying-desktop-next`，不弹窗、不迁移、不补发。旧版登录、配置、本地聊天记录、草稿、待发消息和暂存文件会随目录删除，不能从新版恢复。首次使用新版需要重新登录。旧版仍持有单实例锁或清理失败时，下次启动重试。候选版和隔离验收入口不执行清理。

## 认证与数据边界

- 使用带状态和标准字段的 SDK 0.24.0 配套发行物。托管账号由 SDK 回收，Main 根据 `expired` 或 `failed` 撤下旧视图、回收资源并清理恢复偏好。普通交接与显式退出仍等待关闭回执，不能用状态快照代替写入屏障。
- 聊天窗口打开即收到连接首值。Main 校验当前实例、历史起点、撤回和本人身份后，仅通过具名 IPC 交付展示字段。媒体结果不明时保留原件并要求核对，不能自动重放；原键消息重试和 D2 只读限制不变。项目与任务仍使用独立的应用传输。
- 原生登录发送 `X-MagicChat-Native-Session: 2`，访问及刷新凭据仅在 Main 进程处理；登录页不额外显示协议确认行。
- Renderer 通过限定能力的 Preload Bridge 调用 Main，不全局替换 `fetch`，不直接访问服务器或 Cookie。
- 每个规范化服务器地址（含端口和部署路径）使用独立的持久 Session。登录后通过 Bearer 调用 `/api/client/me` 确认身份。
- 第三方登录：服务端部署迁移 00053 并声明 `desktop_browser_login` 后，桌面端打开系统默认浏览器，复用身份提供方的登录状态，不读取浏览器 Cookie。浏览器通过本机 127.0.0.1 随机端口回传短时授权码，由 SDK 使用 PKCE S256 兑换。请在 5 分钟内完成授权；关闭浏览器标签页后可在登录页点「取消登录」。旧服务器及隔离验收仍使用内置授权窗口。原身份提供方的回调 URL 不变。
- 新目录的 `app-config.json` 保存服务器和桌面偏好，SDK 管理账号会话和聊天库。清理旧目录不会退出新版账号或删除服务端数据。
- 密码、验证码及明文会话凭据不会写入日志或配置文件；可用的系统安全存储加密凭据后才能持久记住登录，否则仅保留当前运行会话。生产版本不允许通过测试环境变量更换数据目录。
- 默认 HTTPS；HTTP 必须显式确认明文传输风险。不跳过证书验证，不自动跟随 API 重定向。
- 退出时先以刷新凭据撤销服务端设备会话，再清除本地凭据；若远端撤销未确认，不把离线清理冒充完整退出。
- 浏览器模式仅显示登录样式，禁用真实登录、发送验证码与服务器切换，不会模拟认证成功。

基础认证接口包括 `GET /api/client/info`、`GET /api/client/me`、`POST /api/client/auth/login`、`POST /api/client/auth/email-code/request`、`POST /api/client/auth/email-code/login` 和 `POST /api/client/auth/logout`；第三方登录按服务端声明的提供方启动授权流程。

## 技术栈

Electron + React + TypeScript + electron-vite + Tailwind CSS。

登录界面按官方 `login-03` block 源码适配（对应命令 `npx shadcn@latest add login-03`），复用已由 CLI 安装的官方基础组件。保留原版 CardHeader、CardContent、FieldGroup 和单栏间距；将顶部第三方登录按钮替换为真实支持的验证码/密码登录入口，不显示未接入的注册按钮、页面品牌标题或侧边占位图。

`components/login-form.tsx` 保存登录 block 结构，`components/settings-dialog.tsx` 保存 `sidebar-13` 设置结构，`features/auth/login-form.tsx` 只负责认证状态 hook。不通过大段自定义 CSS 覆盖组件字号、圆角或间距；只有 Electron 窗口结构和本地中文字体做必要适配。beUI 只增强登录按钮的状态文字。来源、修改说明和 MIT 许可见 `THIRD_PARTY_NOTICES.md`。

Vite / React 插件版本以 electron-vite 的 peerDependencies 为准，锁文件固定依赖。

```text
src/main/          桌面窗口、认证、账号数据库与同步、媒体及系统集成
src/preload/       暴露经过限定的认证、业务数据及系统操作
src/shared/        Bridge 契约、业务类型和输入校验
src/renderer/      React 页面、聊天、项目、文档、会议和主题
src/renderer/components/login-form.tsx  官方 login-03 block 与业务字段
src/renderer/components/settings-dialog.tsx  官方 sidebar-13 block 适配的设置对话框
src/renderer/components/server-settings.tsx  服务器配置 CRUD 与可用性状态
src/renderer/features/auth/  认证状态 hook、服务器选择页、连接状态
```

## SnapKit 截图

在本目录执行 `pnpm install --frozen-lockfile` 和 `pnpm dev` 即可试用固定版本，不需要 Rust、独立服务或同级源码。完全退出旧实例后，在聊天框点击截图或使用已有快捷键（默认 Alt+S）。主进程预热成功时打印 `[截图] SnapKit 已就绪` 和版本号。确认后复制到系统剪贴板，取消不改写，不自动粘贴或发送。录屏权限归实际宿主，macOS 开发时通常为 Electron。

开发版和打包版均只使用 SnapKit。组件加载或预热失败不影响其他功能，点击截图按钮时会提示初始化失败。取消、拒绝授权、钉图、另存为或截图失败都不会自动重试。

macOS 普通开发版和打包版都使用非激活截图面板，不需要同级仓库。模块尚未加载时不排队；加载后即使 GPU 仍在预热，也会在触发时把请求交给 SDK，让它在切换应用或 Space 时撤销原请求。后台截图完成或取消后，请检查原应用仍在前台，且即应保持原先的隐藏或最小化状态。

锁屏、休眠、切离桌面会话、登出、切换账号或登录失效会撤销未提交的截图。退出登录期间，截图快捷键和聊天框按钮均不会发起新截图。唤醒不会解除锁屏限制。已确认的钉图和剪贴板内容属于已交付结果，不随账号退出清空；请手动关闭敏感钉图。

Linux 额外通过 `gdbus` 监听 GNOME / freedesktop 屏保信号。监听意外退出后自动重连，服务恢复时查询 `GetActive`。若锁屏时服务消失，则尝试通过 `loginctl` 查询当前会话的 `LockedHint`；没有明确的解锁结果时保留已知锁定状态。缺少 `gdbus` 的精简桌面只能依赖 Electron 能报告的状态，不能保证识别所有锁屏。

### 聊天录屏

普通开发和打包版使用相同的 SnapKit 发布包（原生绑定 API 5），无需同级源码、Rust 或 FFmpeg。SDK 报告支持录屏时，聊天工具栏的「…」菜单中才显示「录制屏幕」。录制期间可直接点击工具栏上的「停止录屏」。平台能力不代表已获得系统授权。

在「设置 → 快捷键 → 录屏」可以修改全局快捷键，默认 Alt+R。按一次打开录屏选区，开始录制后再按一次停止并预览。当前可发送的聊天窗口在前台时沿用工具栏的确认流程；在其他应用或没有可发送会话时，仅提供本地保存，不自动发送。如果 Alt+R 已被其他功能或系统占用，原有快捷键不变，请为录屏另选组合键。

点击录屏后用原生面板选择区域或屏幕。默认选中「立即」，点击「开始录制」或按回车后直接录制，也可选择「3 秒后」或「5 秒后」。录制不设时长上限，生成无声 H.264 MP4。区域内弹出的通知和其他窗口可能进入视频。首帧就绪后，聊天框的录屏按钮变为红色「停止录屏」，点击后进入预览，不会自动发送。准备、录制和保存期间不可重复截图或录屏。

也可使用原生控制条「结束并保存」或「放弃」。macOS 菜单栏另有「停止并保存」，部分 Linux 桌面需要可用的状态区。控制条、菜单栏和聊天按钮操作同一录屏会话；只处理一次最终结果。录制时切换到其他应用无需切回即应，切换聊天会话则会放弃未发送的录屏。

停止录屏后打开 SnapKit 独立预览，可播放、拖动进度、查看时长与分辨率。选择「保存到本地」不会发送：MP4 / H.264 保存原片；WebM 支持 VP9、VP8 本地转码。取消保存对话框会返回预览，文件同名时请更换名称。如果成片已生成但无法打开预览，会单独询问是否另存 MP4 原片；取消则丢弃，不进入发送流程。

只有点「去发送」才会回到原会话确认发送，可填写说明和 @，发送使用原始 MP4，与本地导出选项无关。超过 100 MiB 仍可另存，但不提供发送入口。关闭预览、切换会话、退出账号或发送令牌过期（10 分钟）会清理未发送的暂存原片。锁屏或休眠会撤销录屏及独立预览。已另存的副本不随暂存原片清理。上线前需核对发布包的录屏支持、编解码许可和各平台真机行为。

### 本地联调：保存 SnapKit 后自动重启开发版

此命令使用同级仓库的 SnapKit 源码代替固定版本。若即应已在运行，会提示本次未启动新实例；若加载或预热失败，点击聊天框截图按钮可看到初始化错误。

将两个仓库放在同一父目录，目录名分别是 `MagicChat` 和 `snapkit`。先退出正在运行的即应（包括托盘实例），然后在 `MagicChat/client/desktop` 执行 `pnpm dev:snapkit`。需安装 Rust 和本机编译工具。macOS 使用系统启动 Electron，便于沿用 Electron 的录屏授权。这个模式加载本地仓库代码，只可用于可信源码。

保存 Rust、macOS 桥接代码（包括 `macos/scroll.inc`）或 npm 入口后，自动为当前主机增量编译；构建成功后，当前截图确认或取消时自动重新启动整个即应开发版，请注意未保存的输入。编译失败不重启。联调产物只放在 SnapKit 的 target 目录，不写入发布包。退出后用普通 `pnpm dev` 即恢复固定依赖。若已构建过宿主，macOS 也可以直接运行：

```sh
open -n "$PWD/node_modules/electron/dist/Electron.app" --args "$PWD" --snapkit-dev
```

### macOS 快捷键耗时诊断

完全退出即应后，运行 `SNAPKIT_TRACE=1 pnpm dev` 可直接对固定发布包计时，不需要编译 Rust。普通开发终端还有其他应用日志，分享时请只选取 `[SnapKit:host]` 和 `[SnapKit:trace]` 行。请在无敏感内容的桌面上分别从即应前台、其他应用前台、即应隐藏和最小化状态按 Alt+S，对比首屏就绪耗时。

需要对照同级源码时，运行 `pnpm dev:snapkit:trace`（需要 Python 3）。该命令使用同级仓库的 `scripts/trace-macos.py` 启动开发实例，等退出后结束。诊断时不自动重启，修改源码后请重新运行。

启动脚本仅转发符合格式的时序行。`[SnapKit:host]` 从快捷键回调开始，`unlocked` 为锁屏检查结束，`ready` 表示已取得 SDK 句柄（原生预热可能未结束），`capture` 和 `submitted` 分别为调用前和取得 Promise 时。`[SnapKit:trace]` 从原生入口开始，关注 `main_begin`、`capture_start`、`frames_done`、`input_ready`。两者各自以微秒计时，不直接相加；均不含按下按键到系统触发回调的延迟。诊断不记录窗口标题、按键内容或图片。

### 固定版本和打包

macOS 通用版、Windows x64 和 Linux glibc x64 / arm64 统一使用 [SnapKit v0.5.2](https://github.com/chaitin/SnapKit/releases/tag/v0.5.2) 的 npm 发布包，不再提交原生文件。主进程开启中文提示，长截图、钉图和另存为按平台能力显示。

该版本的 Windows x64 模块静态链接 MSVC 运行库，录屏要求 Windows 10 2004 或更高版本。Linux 模块以 glibc 2.28 为构建基线，仍需系统图形库和 PipeWire 客户端库，即使只在 X11 下截图也不能省略。以上是 SDK 的要求，桌面客户端还需满足 Electron 的系统要求。

升级时先对照发布页及 `SHA256SUMS` 校验 tgz，再更新依赖地址和锁文件的 SHA-512。该包不通过 npm registry 发布，`pnpm-workspace.yaml` 仅为这个精确版本豁免 npm 发布时间检查。不要单独更换 JS 或原生模块。运行 `node --test tests/screenshot-provider.test.ts` 可验证本机原生绑定、构建来源和接口，无需录屏权限。

发布前检查 `app.asar.unpacked` 下只有当前目标的 SnapKit 原生模块，`app.asar` 中包含完整的 `@chaitin/snapkit/preview/` 资源；macOS 还要验证宿主签名、录屏授权和取消后再次截图。

## 验证

### 正式默认入口（D7）

在 `client/desktop` 下运行 `pnpm verify:sdk-default`。也可以在已准备好本地依赖的环境中使用：

```sh
node_modules/.bin/tsc --noEmit -p tsconfig.json
node_modules/.bin/electron-vite build
DISPLAY=:0 node scripts/sdk-accounts.mjs --verify --primary --packaged
```

该命令使用默认 `out` 和正式 `electron-builder.yml` 的 SDK 资源映射，不传 `--sdk-messaging`，以隔离标记和回环服务运行真实窗口。验证包不调用系统采集、注册全局快捷键或访问更新源；不能用它替代正式安装、签名及升级验证。`DISPLAY=:0` 仅适用于相应的 WSLg 环境。

### Client SDK 独立主进程验证（D0）

这不是正式应用的登录入口。先在 `client/sdk` 完成 `npm run build`，在本目录按锁文件安装依赖并准备好 Electron，然后运行：

```sh
pnpm verify:sdk
```

命令要求本机有 Node 24+、npm、tar 和已安装的 Electron。Linux 还需可用的桌面显示服务、`dbus-run-session`、`gnome-keyring-daemon` 和 libsecret。WSLg 已有 `:0` 显示服务但当前终端未继承 DISPLAY 时，可用 `DISPLAY=:0 pnpm verify:sdk`。脚本不依赖已登录的密钥环，Linux 使用临时 HOME、XDG 目录和独立 D-Bus。

验证脚本在含中文和空格的临时路径中离线组装 SDK 0.24.0 和 ws 8.21.3，生成本机 Electron 目录包。它只使用回环测试服务和合成账号，验证开发入口、打包入口、拒绝不安全存储、账号互斥、退出写盘、离线重开及缺件拒绝启动。完成后移除临时目录，不改正式版的 userData、登录、自动更新或打包配置。这里只验证主进程和 Worker，不验证正式 UI、安装器或签名。

### SDK 账号和只读聊天候选版（D1、D2）

独立构建使用 `electron.sdk.config.ts`，不会覆盖正式版 `out`。候选数据保存在 `jiying-desktop-sdk-candidate`。服务器选择、主题、密码记忆、验证码、第三方授权和切换账号沿用 D1。添加账号关闭当前连接但保留登录；退出登录仅撤销当前账号，不自动恢复其他账号。关闭进程则保留当前账号供下次恢复。

登录后选择一个会话即可查看聊天记录。可按会话名过滤、搜索已同步到本机的消息并定位，向前或向后翻页，回到最新后接收实时更新。显示基础署名、未读和消息摘要；文件、图片和多媒体只展示摘要。候选版不开放发送、已读、文件操作、任务窗口或自动更新。已有待发或未提交已读的账号会在联网前被拒绝，原数据不会被清理，请换专用测试账号。

先在 `client/sdk` 用当前源码重新执行 `npm run build`，在 Desktop 目录安装工程依赖并准备 Electron。只检查版本号不够：本次增加了 `requireEmptyQueue`，不含该能力的旧 0.24.0 发行物不会启动候选版。

```sh
pnpm typecheck:sdk
pnpm verify:sdk-accounts   # 账号、翻页、搜索、实时收信、撤权和只读边界；不接生产服务器
pnpm dev:sdk               # 手动试用，请选择专用测试服务器和账号
```

自动验证使用 SDK 工程已有的 playwright-core，Linux 需要与 D0 相同的显示和密钥环环境。若 pnpm 受其他桌面依赖阻塞，在已有 Electron、electron-vite、TypeScript、ws 及前端依赖的工作区，可直接运行本轮验证过的入口：

```sh
node_modules/.bin/tsc --noEmit -p tsconfig.sdk.json
node_modules/.bin/electron-vite build --config electron.sdk.config.ts
DISPLAY=:0 node scripts/sdk-accounts.mjs --verify
```

`DISPLAY=:0` 仅适用于对应的 WSLg 显示环境。去掉 `--verify` 会打开手动试用窗口，使用独立、持久的候选数据目录，不再限制为回环服务。不要在自动验证中使用真实账号。候选版类型检查不包含旧版截图模块，不能替代全工程检查。

### SDK 消息收发候选版（D3）

**以下两个命令是独立候选版的验证入口，正式 `pnpm dev` 已默认收发。** 手动试用使用 `jiying-desktop-sdk-messaging` 独立目录，和 D2 只读候选版及正式版都不共享账号或队列。请使用专用测试服务器和测试账号。`pnpm dev:sdk` 保持只读；不要通过复制目录切换运行模式。

```sh
pnpm verify:sdk-messaging  # 临时账号、回环服务和真实 Electron 窗口
pnpm dev:sdk-messaging     # 手动试用，会产生真实的消息和已读操作
```

也可用上节的本地 electron-vite 命令构建，然后执行 `DISPLAY=:0 node scripts/sdk-accounts.mjs --verify --messaging`。在已有显示环境下按需省略 `DISPLAY=:0`。去掉 `--verify` 进入手动试用，使用持久的收发候选目录。

翻页、搜索定位或查看引用时，有发送权限的会话仍保留输入框。可输入文字或 Markdown，右键消息或点悬浮“更多操作”可回复，点引用块定位原消息。群聊中输入 @ 选择成员或所有人。Enter 发送，Shift + Enter 或 Ctrl + Enter 换行。待发不等于已送达；失败时只点原气泡的重试图标。遇到待核对提示，先检查队列和聊天记录，恢复草稿不会重发。

聊天页当前选中的会话在打开和收到新消息时，按 SDK 确认的最新序号自动标为已读。窗口失焦、浏览历史或定位消息不影响已读，也不会因此跳到底部。切换会话、离开聊天页或失去读取权限后，原会话不再自动标为已读。

正式版和收发候选版的历史页、定位页也可在当前可见气泡上悬停、点“更多操作”或右键，按权限使用回应、回复、转发、多选、创建话题和撤回。编辑、引用和收信不会跳离历史；手动回到最新会保留草稿。主动发送的消息由 SDK 受理后才自动回到最新，结果未确认时留在原页核对。D2 只读版不开放这些写操作。

收发版还支持以下操作：

- 单独发送 HTTP、HTTPS 或 www. 开头的网址时优先生成链接卡片（即使已开启 Markdown）；正文中夹带的网址仍按当前输入模式处理。链接和名片在合并转发中也可打开。点击联系人、群或应用名片进入通讯录，点击任务卡片时会重新确认访问权限。
- 投票题干保留 Markdown 格式。发送投票、图表、贴图或附件时携带当前引用，入队后清除这条引用，保留未发送的文字和提及。尚未确认的实体卡片只显示类别，收到服务端标题和地址后才可以打开。
- 到达话题最早一页时，在回复前展示仍有权查看的来源消息。来源不计入话题的消息序号或已读，也不能在话题内对它投票、回复或转发。
- 选择消息和图表消息从输入栏「…」进入。表情面板分为静态表情、动图表情和我的收藏；静态表情插入草稿，在线表情点击单独发送、右键管理收藏，不清空正在编辑的文字。表情消息的更多操作和右键菜单均可「收藏该表情」。表情与合并转发消息不显示添加回应及创建话题入口。
- 「我的收藏」中点击「＋」选择 JPG、静态 PNG 或 WebP（原图不超过 16 MiB），预览并输入 1 至 8 个字的名称后添加。静态图自动缩放、转换为 WebP；动态 WebP 须在 512 KiB 以内，宽高均不超过 512 像素。结果未确认时重新打开收藏核对，不要重复上传。
- 对已确认消息添加或取消回应。撤回本人文字或 Markdown 后，只有服务端回执包含可编辑原文且输入框为空时，才能在当前页面恢复一次；恢复不会发送。
- 右键点“转发”发送单条，或点“多选”选择消息后用底部工具栏逐条转发、合并转发。部分失败只重试失败会话。回执不明时先检查目标会话，不重复提交。
- 从消息创建话题。查看不自动参与；参与或归档前复核当前权限。

### SDK 附件与多媒体（D4，沿用收发候选版）

使用上节的 `pnpm dev:sdk-messaging`，无需另建数据目录。默认只读版没有媒体桥，只展示附件摘要。请在专用测试账号中操作，手动确认发送会写入真实队列。

- **发送。** 在会话输入栏点图片、文件或视频，或粘贴、拖入单个文件。粘贴和拖放上限 20 MiB，更大文件用系统选择器。普通文件上限 500 MiB，图片限 PNG、JPEG、WebP 且不超过 5 MiB，视频限 MP4、WebM 且不超过 100 MiB。选择有效期 10 分钟，离开原会话后失效。确认时可为图片或视频添加说明，引用随本次附件发送，原文字草稿保留。
- **语音。** 点击麦克风后才请求录音权限，录音期间通过当前账号的 SDK 服务实时转录，最长 60 秒、最大 1 MiB。再次点击「正在录音」停止并试听。「发送语音」发送录音；「发送文字」仅将转录内容插入草稿，确认后再手动发送；「取消」丢弃录音。转录不可用时仍可试听和发送语音。发送结果未确认时先核对待发队列和聊天记录。
- **下载与预览。** 图片自动缓存，单击放大。视频仅在点击播放或下载时获取，播放不弹保存框。附件和视频点击下载先选择保存位置，再从 SDK 缓存复制，缺少缓存时下载；取消选择不会启动下载。图片和视频预览窗口也可下载，右键“另存为”可另选位置。语音在气泡内播放，合并转发的父消息撤回时关闭详情和预览。
- **打开所在文件夹。** 桌面主进程用独立的 `saved-files.sqlite` 按账号和远端文件 ID 记录最后一次成功保存的位置及摘要，不向页面暴露路径。保存后点击文件夹图标定位副本，不执行文件。副本丢失时从缓存恢复，缓存失效时按当前权限重新获取；目录已变化或文件内容不同时重新选址，不覆盖已有文件。清理 SDK 缓存不删除另存的副本。待发文件没有稳定的远端 ID，只提供另存，不记录位置。
- **截图和录屏。** 手动模式使用本机匹配平台的 `@chaitin/snapkit`，版本须与 `package.json` 锁定的发布包一致。缺包不显示采集入口；录屏还需要原生组件报告支持。截图只写剪贴板，不会自动提交。录屏须先在原生预览选择“去发送”，再回到原会话点“确认发送”。锁屏、休眠或离开会话会中止采集。

在 `client/desktop` 使用上节的 `pnpm verify:sdk-messaging` 可复现隔离验证。若有已安装的本地依赖，也可直接执行：

```sh
node_modules/.bin/tsc --noEmit -p tsconfig.sdk.json
node_modules/.bin/electron-vite build --config electron.sdk.config.ts
DISPLAY=:0 node scripts/sdk-accounts.mjs --verify --messaging
DISPLAY=:0 node scripts/sdk-accounts.mjs --verify
```

自动用例使用回环服务、临时账号、合成文件、画布和静音轨，模拟文件对话框，不读取真实屏幕、系统剪贴板或麦克风。原生 SnapKit 及系统权限、真实文件对话框和跨平台安装包需另行验收。

### SDK 通讯录与应用层项目任务（D5）

正式版默认启用，独立收发候选版也可用 `pnpm dev:sdk-messaging` 进入。主导航可切换“聊天”“通讯录”“项目管理”，从用户菜单打开“个人资料”可修改昵称和头像。D2 只读版不提供这些入口或办公写入桥。

**开发边界。** 项目、任务、群关联和封面由 `src/main/business/` 实现。`project-api.ts` 管理方法和路径白名单、分页筛选、重复标签及 JSON 回执；`projects.ts` 维护授权快照，`task-host.ts` 约束各窗口可用的操作。重构这些接口时不改 SDK 内核。`project-cover.ts` 只从授权列表取图片地址，不附带凭据或跟随跳转，限制为 1 MiB、20 秒的 WebP。原版 UI 不接收服务端封面地址。

主进程用 `applicationRoute` 向当前账号管理器注册应用规则，经 `requestApplicationJSON` 复用同一个 Worker 的认证传输，不使用聊天 `client.request`。只向窗口暴露具名 IPC，不提供通用请求入口。只读版不注册该能力。旧版同号 SDK 缺少此能力，须先在 `client/sdk` 执行 `npm run build`，再重新构建 Desktop。

- **通讯录。** 按名称查找联系人、群聊和应用，打开会话或加入公开群。可见联系人和应用的列表、详情随 SDK 更新在线状态；没有状态或断线重置时不标为离线。群主和管理员按权限管理成员、名称、公告、可见性与头像。创建群聊或修改资料后若提示等待同步，请刷新核对，不要重复提交。
- **通讯录加载。** 进入工作区时预读当前账号的本地名单。切换到通讯录时先显示已有名单，再后台刷新；空名单也算有效缓存。断网时保留已有名单。没有缓存时才显示加载提示，同步失败可点“重试”。
- **聊天记录搜索。** 全局搜索默认打开“综合”，与“聊天记录”一样只检索本地消息，未命中也不会转查云端。主动切换到“聊天记录（云端）”才将当前关键词发给当前服务器；继续输入时停顿 500 毫秒后再查。关键词为 2～200 个字符，只查最近一年有权查看的消息，最多 10 条。单击结果定位原消息。切换分类或关闭弹窗会取消在途云端查询。
- **合并转发。** 在聊天中点“聊天记录”查看署名、时间和子消息，可继续展开嵌套记录，按需下载或预览附件。父消息撤回或离开该消息页时，相关详情和独立预览失效。搜索结果和 D2 只读版只显示摘要。
- **我的应用。** 可创建、编辑、启停应用和设置可见范围。目录不返回连接密钥；仅在明确查看或轮换时显示，关闭弹窗即清除显示内容。轮换会使旧密钥失效，请勿使用真实业务应用做验证。
- **项目。** 个人项目使用自己的头像；普通项目按需加载已授权的 WebP 封面，缺图或读取失败时显示默认图标。点搜索栏旁的“更多操作 → 刷新”获取新封面。右键普通项目可管理关联群聊。若操作成功但回读失败，点“刷新关联”核对结果，不重复提交。
- **独立窗口。** 看板可打开独立项目窗或指定任务详情。任务窗可修改任务、添加评论和图片，并分享当前任务卡片。切换或退出账号会关闭该账号的项目、任务和媒体预览窗口。任务图片使用 SDK 临时附件，不能把其他任务的文件标识直接用于当前窗口。

复现方式同 D4：先构建，再分别运行 `node scripts/sdk-accounts.mjs --verify` 和 `node scripts/sdk-accounts.mjs --verify --messaging`。回环服务仅使用临时账号、模拟应用和合成图片，任务窗与项目窗使用真实 Electron。手动试用会向所选服务器提交管理操作，请用专用测试账号。

在 `client/sdk` 运行 `SDK_DESKTOP_TEST=1 node tests/server/run.mjs` 可用 Go 内存路由运行 `client/desktop/scripts/sdk-probe/projects-server.mjs`。校验个人项目隔离、任务增删改查及多标签查询，必须看到 `--- PASS: TestIndependentSDK`。不访问已部署服务或桌面用户目录。

### SDK 桌面行为与目录包验收（D6）

正式版可在左下角“设置 → 通知”分别控制系统通知、摘要和提示音。主窗正处于前台并查看该会话最新页时不重复提醒。锁屏、会话失活或休眠时关闭已显示的通知并中断采集；恢复网络不等于解锁。点击已失效或已撤回消息的通知不会打开旧内容。

关闭主窗口即退出。候选版不使用正式更新源，不开放下载、安装或重启安装操作。

在 `client/desktop` 运行 `pnpm verify:sdk-release`，或沿用已安装的工具执行以下命令（`DISPLAY=:0` 适用于本机 WSLg）：

```sh
node_modules/.bin/tsc --noEmit -p tsconfig.sdk.json
node_modules/.bin/electron-vite build --config electron.sdk.config.ts
DISPLAY=:0 node scripts/sdk-accounts.mjs --verify
DISPLAY=:0 node scripts/sdk-accounts.mjs --verify --messaging --packaged
```

最后一条命令在临时目录生成完整的本机 Electron 目录包，以 ASAR 和随包 SDK 启动。它强制只用回环服务，先让消息进入待发队列再退出，核对停机样本，启动空白 D2 只读目录，再回到原收发目录检查同键续发和草稿恢复。测试结束清理临时包，不输出发布安装程序，不接触正式版目录。命令名中的 `release` 指发布前自检，不会上传或发布。

**不要把此演练当作正式降级。** 隔离演练保留合成旧库，正式入口会清理旧版目录。缺少锁定版本的 SnapKit 时，候选版检查可独立运行，但全工程类型检查及原生采集验收需先安装对应依赖。

### 桌面应用常规检查

```bash
pnpm typecheck
pnpm format:check
pnpm build

# 在 Windows 或 WSL/Linux 生成未签名的 Windows x64 NSIS 安装包
# 默认 GitHub 下载源不可用时可临时使用与 Electron 相同的镜像策略
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ \
ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/ \
  pnpm pack:win

# 准备 Electron 运行时并启动开发程序
pnpm setup:electron
pnpm dev
```

Windows 安装包输出到被 Git 忽略的 `dist/Jiying-Desktop-*-win-x64.exe`。它未做代码签名，仅用于本机体验，不能作为正式发布包。

## 桌面更新

Windows、macOS 和 Linux 共用官网 `/releases/version.json`，按 `windows`、`macos`、`linux-amd`、`linux-arm` 字段的 `build` 检查更新。保留 `build`、`version`、`url`（Windows EXE / macOS DMG / Linux AppImage）；Windows/macOS 可增加 `updateFeed`，指向官网 HTTPS `/releases/` 下以 `/` 结尾的发布目录，其中分别包含 `latest.yml` + EXE + EXE.blockmap，或 `latest-mac.yml` + ZIP + ZIP.blockmap。路径由清单动态决定，客户端仍会限制来源与元数据文件名并核对清单版本。发布目录需支持对大文件的 HTTP Range 请求，否则差分下载可能回退全量。没有 `updateFeed` 的旧清单仍按完整安装包流程工作。Windows 当前预览包未签名：可先发布这些更新制品，但**不要在官网 Windows 清单加入 `updateFeed`**；配置正式签名、在 `electron-builder.yml` 启用签名校验并验收真机更新后才启用差分下载。

启动时自动检查一次；“关于”页可手动检查。有新版时用户确认下载并查看进度。带 `updateFeed` 的正式 Windows 包用 electron-updater 尝试差分下载，失败则下载完整安装包；点击“安装更新包”打开可见 NSIS 安装向导，客户端不主动退出。macOS 从 ZIP 准备自动更新，用户正常退出时安装，也可自行选择“现在重启更新”；无 `updateFeed` 时仍打开 DMG 手动替换。Linux 仍打开 AppImage 所在目录供手动替换。开发模式下不应测试真实安装操作。`pnpm pack:mac` 需要在 macOS 上执行；`pnpm pack:linux` 在 Linux 上执行。上述本地预览包不等同于经过平台签名、公证及真机验收的正式安装包。

## 屏幕共享选择

会议中的共享按钮沿用当前窗口上次选择的方式，旁边的箭头可切换方式。macOS 15.2 及以上支持系统窗口高亮选择和预览卡片；Windows 支持移动到真实窗口后点击选择和预览卡片，按 Esc 或右键取消。Linux X11 安装 `xwininfo` 后提供点击窗口选择，也可使用预览卡片；Wayland 由桌面环境的授权选择器决定可共享的屏幕或窗口。

退出会议、导航离开会议页面、关闭会议窗口或渲染进程退出都会取消当前选择任务。取消后保持未共享状态，稍后返回的选择结果不能重新开启共享。系统权限拒绝和正常取消保持静默；设备故障仍显示错误。平台提供的选择方式不同，无法保证不同系统拥有完全一致的界面。
