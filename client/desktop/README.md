# 即应 · 新桌面客户端

**Electron 桌面客户端**位于 `client/desktop/`，与移动客户端独立。

## 启动

环境：Node.js 24+、pnpm 11+。Linux 桌面运行需要图形会话和 Electron 所需的系统库。

```bash
cd client/desktop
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

推送 `desktop/<标识>` 标签后，CI 构建 Windows x64 NSIS、Linux x64/arm64 AppImage、macOS universal DMG 和 ZIP，并生成 Windows/macOS 更新元数据（`latest.yml`、`latest-mac.yml`）及两份 blockmap。发布计划会校验产物和元数据中的版本、大小、SHA-512，然后通过 GitHub Release Draft 事务发布。macOS 构建需要 Developer ID 证书与 Apple 公证凭据；缺失时发布失败，不会上传未签名的 DMG/ZIP。Windows 当前仍是未签名的预览包。

安装包的版本及更新 build ID 来自 `package.json` 的 `version` 和 `buildId`，而非标签名称；发新版时两者必须同时递增（自动更新器按 SemVer 比较）。应用内更新读取官网的 `releases/version.json`；GitHub Release 不会自动上传官网静态文件或修改官网清单。需先把安装包、blockmap 和更新元数据放在对应的官网发布目录并核对可下载，再最后更新 `version.json`。旧客户端仍只读取清单中的 `url`。

## 当前内容

- 应用每次启动先显示服务器选择页，不自动连接上次服务器；选择并连接成功后进入官方 shadcn `login-03` 登录页。
- 邮箱验证码（8 位）/密码登录，根据服务端能力显示可用方式；默认优先验证码，登录方式使用官方 shadcn Tabs。
- 登录页左上方提供“切换服务器”按钮，可退回服务器选择页；两个入口页底部显示“当前系统由即应 Chat驱动”，官网链接通过受限 IPC 在系统浏览器打开；服务端控制验证码重发倒计时，支持 Retry-After、连接失败重试和 Enter 提交。
- 原生 Bearer 认证（1 小时访问凭据、90 天闲置/365 天绝对期限的轮换刷新凭据）、系统安全存储、重启恢复登录与跨服务器隔离；仅第三方 OAuth 跳转临时使用 Cookie。
- 登录成功后展示真实账号和工作空间信息；聊天工作空间尚未实现。
- 基于官方 shadcn `sidebar-13` block 的设置对话框集中提供浅色/深色主题、服务器配置与关于信息；服务器页支持新增、查看、编辑、删除和可用性检测；全界面统一使用 Hugeicons 免费图标集。
- 减少动态效果支持、键盘焦点、小窗口滚动。
- 全界面使用内置 MiSans Regular/Medium/Bold 原始 WOFF2，不依赖系统字体或外部字体 CDN；代码块继续使用 JetBrains Mono。MiSans 来源和文件哈希见 `THIRD_PARTY_NOTICES.md`，发布前需核对字体分发授权。
- 默认窗口 1280 × 900，最小窗口 760 × 560（逻辑像素）；使用操作系统原生标题栏及最小化/最大化/关闭按钮，不在 Renderer 自绘窗口框架。原生标题使用“即应”，由操作系统字体绘制，内置 MiSans 只作用于页面内容。

**尚未实现聊天、消息数据库、多账号列表或第三方登录。** Electron 使用独立的 `jiying-desktop-next` 用户数据目录，不读取旧客户端数据。

## 认证与数据边界

- 原生登录发送 `X-MagicChat-Native-Session: 2`，访问及刷新凭据仅在 Main 进程处理；登录页不额外显示协议确认行。
- Renderer 通过限定能力的 Preload Bridge 调用 Main，不全局替换 `fetch`，不直接访问服务器或 Cookie。
- 每个规范化服务器地址（含端口和部署路径）使用独立的持久 Session。登录后通过 Bearer 调用 `/api/client/me` 确认身份；第三方 OAuth 的临时 Cookie 仅用于一次性兑换原生凭据。
- `login-preferences.json` 使用 v2 格式保存服务器名称/地址列表、当前服务器、HTTP 风险确认和每台服务器最近的邮箱，不保存密码或验证码；旧版 v1 单服务器配置会自动迁移。
- 密码、验证码及明文会话凭据不会写入日志或配置文件；可用的系统安全存储加密凭据后才能持久记住登录，否则仅保留当前运行会话。生产版本不允许通过测试环境变量更换数据目录。
- 默认 HTTPS；HTTP 必须显式确认明文传输风险。不跳过证书验证，不自动跟随 API 重定向。
- 退出时先以刷新凭据撤销服务端设备会话，再清除本地凭据；若远端撤销未确认，不把离线清理冒充完整退出。
- 浏览器模式仅显示登录样式，禁用真实登录、发送验证码与服务器切换，不会模拟认证成功。

使用接口：`GET /api/client/info`、`GET /api/client/me`、`POST /api/client/auth/login`、`POST /api/client/auth/email-code/request`、`POST /api/client/auth/email-code/login`、`POST /api/client/auth/logout`。

## 技术栈

Electron + React + TypeScript + electron-vite + Tailwind CSS。

登录界面按官方 `login-03` block 源码适配（对应命令 `npx shadcn@latest add login-03`），复用已由 CLI 安装的官方基础组件。保留原版 CardHeader、CardContent、FieldGroup 和单栏间距；将顶部第三方登录按钮替换为真实支持的验证码/密码登录入口，不显示未接入的注册按钮、页面品牌标题或侧边占位图。

`components/login-form.tsx` 保存登录 block 结构，`components/settings-dialog.tsx` 保存 `sidebar-13` 设置结构，`features/auth/login-form.tsx` 只负责认证状态 hook。不通过大段自定义 CSS 覆盖组件字号、圆角或间距；只有 Electron 窗口结构和本地中文字体做必要适配。beUI 只增强登录按钮的状态文字。来源、修改说明和 MIT 许可见 `THIRD_PARTY_NOTICES.md`。

Vite / React 插件版本以 electron-vite 的 peerDependencies 为准，锁文件固定依赖。

```text
src/main/          桌面启动、窗口、IPC 校验和认证控制器
src/preload/       仅暴露限定的认证操作
src/shared/        Bridge 契约、认证类型和输入校验
src/renderer/      独立 React 页面、组件和主题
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

普通开发和打包版使用相同的 SnapKit 发布包（原生绑定 API 5），无需同级源码、Rust 或 FFmpeg。SDK 报告支持录屏时，聊天工具栏的截图按钮旁才显示录屏入口。平台能力不代表已获得系统授权。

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

macOS 通用版、Windows x64 和 Linux glibc x64 / arm64 统一使用 [SnapKit v0.5.1](https://github.com/chaitin/SnapKit/releases/tag/v0.5.1) 的 npm 发布包，不再提交原生文件。主进程开启中文提示，长截图、钉图和另存为按平台能力显示。

该版本的 Windows x64 模块静态链接 MSVC 运行库，录屏要求 Windows 10 2004 或更高版本。Linux 模块以 glibc 2.28 为构建基线，仍需系统图形库和 PipeWire 客户端库，即使只在 X11 下截图也不能省略。以上是 SDK 的要求，桌面客户端还需满足 Electron 的系统要求。

升级时先对照发布页及 `SHA256SUMS` 校验 tgz，再更新依赖地址和锁文件的 SHA-512。该包不通过 npm registry 发布，`pnpm-workspace.yaml` 仅为这个精确版本豁免 npm 发布时间检查。不要单独更换 JS 或原生模块。运行 `node --test tests/screenshot-provider.test.ts` 可验证本机原生绑定、构建来源和接口，无需录屏权限。

发布前检查 `app.asar.unpacked` 下只有当前目标的 SnapKit 原生模块，`app.asar` 中包含完整的 `@chaitin/snapkit/preview/` 资源；macOS 还要验证宿主签名、录屏授权和取消后再次截图。

## 验证

```bash
pnpm typecheck
pnpm format:check
pnpm build

# 在 Windows 或 WSL/Linux 生成未签名的 Windows x64 NSIS 预览安装包
# 默认 GitHub 下载源不可用时可临时使用与 Electron 相同的镜像策略
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ \
ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/ \
  pnpm pack:win

# 准备 Electron 运行时并启动开发程序
pnpm setup:electron
pnpm dev
```

Windows 预览安装包输出到被 Git 忽略的 `dist/Jiying-Desktop-Preview-*-win-x64.exe`。它未做代码签名，仅用于本机体验，不能作为正式发布包。

## 桌面更新

Windows、macOS 和 Linux 共用官网 `/releases/version.json`，按 `windows`、`macos`、`linux-amd`、`linux-arm` 字段的 `build` 检查更新。保留 `build`、`version`、`url`（Windows EXE / macOS DMG / Linux AppImage）；Windows/macOS 可增加 `updateFeed`，指向官网 HTTPS `/releases/` 下以 `/` 结尾的发布目录，其中分别包含 `latest.yml` + EXE + EXE.blockmap，或 `latest-mac.yml` + ZIP + ZIP.blockmap。路径由清单动态决定，客户端仍会限制来源与元数据文件名并核对清单版本。发布目录需支持对大文件的 HTTP Range 请求，否则差分下载可能回退全量。没有 `updateFeed` 的旧清单仍按完整安装包流程工作。Windows 当前预览包未签名：可先发布这些更新制品，但**不要在官网 Windows 清单加入 `updateFeed`**；配置正式签名、在 `electron-builder.yml` 启用签名校验并验收真机更新后才启用差分下载。

启动时自动检查一次；“关于”页可手动检查。有新版时用户确认下载并查看进度。带 `updateFeed` 的正式 Windows 包用 electron-updater 尝试差分下载，失败则下载完整安装包；点击“安装更新包”打开可见 NSIS 安装向导，客户端不主动退出。macOS 从 ZIP 准备自动更新，用户正常退出时安装，也可自行选择“现在重启更新”；无 `updateFeed` 时仍打开 DMG 手动替换。Linux 仍打开 AppImage 所在目录供手动替换。开发模式下不应测试真实安装操作。`pnpm pack:mac` 需要在 macOS 上执行；`pnpm pack:linux` 在 Linux 上执行。上述本地预览包不等同于经过平台签名、公证及真机验收的正式安装包。
