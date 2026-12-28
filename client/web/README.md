# MagicChat Web

## 重构基线与边界

基线 d2cc971f：Web 124 个测试文件、662 个用例通过，Chromium 真实 Worker 和 Go 内存双账号联调通过。原 ClientDataProvider 2423 行，同时组装 SDK 和旧 HTTP 消息实现。删除旧实现时以业务场景而非测试数量判断覆盖。

- 主窗口由 SDK 决定消息是否受理、重试、顺序及历史可见范围；Web 只负责展示窗口、选中、滚动和定位。待发不推进已读或分页，缺口不能跨越，撤权后不得恢复旧记录。
- 独立工作区不打开聊天库。项目、任务、协同文档保留自己的数据入口；分享交给主窗口确认。通讯录仅在需要列出名单时请求。
- 每次迁移先验证对应模块，再运行 pnpm exec vitest run、pnpm lint、pnpm build --outDir dist-sdk。涉及账号、消息、窗口的变更还需运行下方两组浏览器验收。

### 代码放在哪里

| 目录 | 职责 |
| --- | --- |
| app/、App.tsx、pages/ | 组装窗口、路由、会话与页面，不再实现一套消息收发逻辑 |
| components/icons/ | Web 通用图标统一使用 Hugeicons。通过 `@/components/icons` 引入；新增图标使用单个 ESM 模块和 `createIcon`，默认描边为 2，带独立含义的图标须提供可访问名称。 |
| features/ | 按业务组织状态、操作、类型和局部视图。主聊天和话题共享发送与定位，各自判断草稿和已读条件 |
| components/ui/ | 基础展示与交互。需要 SDK 头像时使用 features/profile 下的 ProfileAvatarImage，不能自行释放 SDK 共享的本地地址 |
| sdk/ | Web 对独立客户端 SDK 的适配与 Worker 生命周期。跨平台实现位于 ../sdk |
| lib/ | 数据接口、转换和通用工具。任务类型等业务模型从所属功能模块导入，不从组件导入 |

保留的业务组件可以继续放在 components/。ClientDataProvider 负责装配，聊天资料投影和资料事件订阅由 features/profile 管理。话题、聊天附件和表情参与者查询只走 SDK。独立工作区的任务 Markdown 图片使用业务文件接口，不占用聊天附件租约。

### 自动检查

- 在 client/web 运行 `pnpm lint`。eslint.config.js 和 scripts/web-boundaries.mjs 检查基础 UI 对 SDK 和业务模块的直接引用、数据层或 SDK 对页面和组件的反向引用、生产代码导入测试模块，以及旧 HTTP 消息发送、转发和分页路径。
- 主窗口缺少 SDK 时阻止业务装配，不回退到 HTTP。只有显式声明 `workspace` 的独立工作区可以不加载聊天 SDK。
- 旧协议样例只用于 `src/test/legacy-*.ts` 的契约测试。生产代码禁止直接请求消息、已读、话题和历史附件接口。修改规则时运行 `pnpm exec vitest run web-boundaries.test.ts`。
- 静态规则只覆盖可识别的引用与路径字面量、模板，不追踪任意字符串拼接或间接调用。提交前仍需运行全量测试和生产构建；网络与窗口行为按下方两组浏览器命令验收。

## SDK 聊天和通讯录

主窗口只使用客户端 SDK。Vite 开发及生产构建均要求存在与当前源码匹配的 SDK 产物，不会回退到旧版。修改 SDK 后须重新构建并重启 Vite。使用 Node 24+、pnpm、Rust 1.90+（含 wasm32-unknown-unknown），从仓库根目录执行：

```sh
cd client/sdk
npm ci
npm run build
cd ../web
pnpm install --frozen-lockfile
pnpm dev
```

仅在本机 localhost、127.0.0.1 或 HTTPS 下使用。开发代理默认转发至本机 20080 端口，可用 TARGET 指定配套服务端。登录页先启动轻量 SDK Worker，由它请求服务器信息、处理登录及恢复 Cookie 身份。主窗口确认身份后在同一个 Worker 加载 WASM、SQLite 和聊天服务，需要 Web Locks 和 OPFS。退出时关闭账号库并释放锁。刷新需联网恢复身份。独立文档和任务页只使用认证阶段，不占用聊天锁；同源第二个聊天窗口提示关闭已有窗口。第三方登录保留服务端跳转。

聊天主窗口由 SDK 处理会话列表、文字/Markdown/链接、已读、置顶、免打扰、引用定位和双向翻页。有待发消息时不要清除站点存储。

聊天主窗口要求 SDK 0.24.0。正文和首屏偏好通过公共子路径导入，Worker 与 WASM 按版本发布。主聊天和话题输入即时进入 SDK 编辑会话，发送后可继续输入。回执不明时先核对聊天记录和待发队列，恢复原文不会重新发送。头像按挂载期持有，待发图片从 SDK 暂存件获取本地预览。

- 使用带 `client.state` 的配套产物。首屏和后续连接提示来自 SDK 快照；浏览器只上报网络与前台变化。主动离线和实时连接暂断分开显示，退出和认证过期不混用。Web 使用独立 Worker，历史隔离失败时会撤下工作区并关闭本次实例。
- 旧记录在 `client/shared/sdk-display.ts` 兼容转换，撤回与历史起点优先于缓存内容。表情写入优先读取 `execution` 和 `recovery`，未确认的上传不会自动再发。项目、任务、文档仍由应用层处理。

### 聊天表情包（SDK 0.20.0）

- 聊天和话题共用笑脸入口。顶部三个图标依次为「静态表情」「动图表情」「我的收藏」，不弹出分类名称提示。静态表情以 Emoji 插入文字，点按动图或收藏表情直接发送并立即收起面板，不清除草稿。消息旁的表情回应仍只使用 Emoji。每次打开面板后首次进入「动图表情」或「我的收藏」时刷新一次目录。
- 只有表情消息的右键或更多菜单提供「收藏表情」。「我的收藏」首格的「＋」可添加本地图片。右键点击收藏的表情，选择「删除」并确认后，仅从收藏中移除，不影响已发送的消息。原图支持 JPEG、静态 PNG 和 WebP，原文件最大 16 MiB；静态图按需缩小和转码，合规动态 WebP 原样上传。GIF、动态 PNG 或需要重新编码的动图请先转成合规 WebP。
- 上传会创建长期公开的图片，持链接即可查看；取消收藏不会删除资源。关闭上传窗口只停止等待，不撤销已提交的请求。结果未知时重新打开「我的收藏」核对，勿直接重新上传。Web 在离屏、换号和关闭预览时归还 SDK 句柄，解码失败时只作废出错的图片副本。
- 面板默认只取可见表情的静态封面（最长边 128px）。服务端优先使用首帧，开场近乎透明时改选更清晰的合成帧。鼠标停留 100ms 后才按需获取原图，原位播放；移开、滚动、切换标签、隐藏页面或关闭面板都会停止预览。点击发送不等待原图。聊天消息仍使用原图。旧表情没有缩略图或离线时只有原图缓存，面板会在本地绘制静态预览。
- 部署时先应用服务端迁移 `00052_sticker_thumbnails.sql`，并随 Web 发布 `public/assets/stickers/builtin/thumbnails/`。服务端有对象存储配置时，启动后按批补齐旧资源，失败项下次启动重试。自定义缩略图位于公开桶的 `stickers/thumbnails/`；原图和缩略图域名均须允许 Web 跨域 GET，直返 image/webp，不要求 Cookie 或跳转。SDK、Worker 和 WASM 一起更新，SQLite v7 不能混用旧内核。

### 当前接入范围（2026-12-17）

- 卡片、名片和其他消息一样先进入本地发送队列。全局搜索中的聊天记录和历史附件列表查云端，需要联网；视频优先播放已下载的副本，未缓存时仍通过临时地址按范围播放。
- 草稿按账号从 SDK 批量恢复，保留七天内的正文、提及和引用。SDK Web 适配层负责延迟提交、旧快照合并和退出时备份未确认的写入或清除记录；页面只负责编辑和数据格式校验。草稿不跨设备同步。
- 主要聊天和通讯录头像通过 SDK 读取缓存。聊天不轮询本人资料和项目列表，打开项目页或选择关联项目时再加载项目。
- 本人昵称、头像、应用创建与编辑、应用头像、接入信息、密钥轮换和删除均经 SDK。群与项目关联同其他项目接口一样由 Web 业务层使用同源 Cookie 请求，不通过聊天 SDK。旧服务端缺少群项目读接口时会提示重试。
- 统一使用组织通讯录，可直接向启用的用户发起私聊，仍遵守拉黑规则。项目、任务、文档的独立业务页面、协同编辑和语音识别保留自己的协议。
- 独立文档和任务窗口通过同源 BroadcastChannel 将卡片交给已打开的同账号聊天窗口，接收方选择和发送确认在聊天窗口进行。没有主窗口时请先打开聊天再重试。
- 主窗口由 SDK 获取服务器信息、恢复身份、读取消息图片及解析视频播放地址。全局搜索仅在输入关键词并需要目录结果时加载一次名单。浏览器测试按请求发起脚本检查主窗口直连。

### 分阶段接入记录

第六阶段（2026-12-17）：单聊和应用会话的输入状态由 SDK 续报和清除。输入框失焦、草稿清空、切换会话或窗口转入后台时停止上报。SDK 筛选实时新消息，Web 沿用声音和桌面通知偏好；窗口可见且聚焦时，当前会话不弹桌面通知。点击通知可进入对应会话。桌面通知需要浏览器授权，关闭页面后不提供后台推送。

第五阶段（2026-12-17）：聊天主窗口通过 SDK 处理群管理、成员列表、话题列表与详情、创建与参与话题、归档话题，以及消息撤回、表情回应、投票和转发。群操作已成功但资料尚未同步时，只刷新资料，不重复提交命令。转发部分失败时，在原对话框重试只发送到失败的会话，并复用原操作 ID。项目与群的关联、应用管理仍沿用原接口。

第四阶段（2026-12-17）：进入通讯录、打开全局搜索、建群或邀请成员时按需请求目录。登录、定时刷新、切回前台、重连和目录通知不会触发全量请求。成员增删在下次打开列表时更新；聊天所需的单项资料和权限变更独立处理。请先按上面的步骤重新构建 SDK。

第三阶段（2026-12-17）：文件、图片、视频和语音由 SDK 暂存并排队。待发占位只表示本机已受理，失败请点击消息上的重试按钮，保留原消息 ID。图片展示、语音播放和文件下载使用 SDK 缓存，未缓存时需要联网。图片可能经过服务端转码，发送成功不代表已有可离线查看的副本。视频播放沿用临时地址按需读取，避免打开会话就下载完整视频。

```sh
# 在 client/web 执行。测试使用隔离 HTTP/WS 对端及真实 Worker。
pnpm build --outDir dist-sdk
CHROMIUM=/path/to/chromium node scripts/sdk-browser.mjs
# 使用真实 Go 路由、内存 SQLite 和两个隔离浏览器账号；不连接部署数据库
(cd ../sdk && SDK_WEB_TEST=1 CHROMIUM=/path/to/chromium npm run test:server)
```

Docker 构建 deploy/caddy/Dockerfile 时使用 BuildKit。独立阶段构建 SDK，版本化资源随 Web 一起部署，不依赖本地构建产物。

## React + TypeScript + Vite + shadcn/ui

This is a template for a new Vite project with React, TypeScript, and shadcn/ui.

## Adding components

To add components to your app, run the following command:

```bash
npx shadcn@latest add button
```

This will place the ui components in the `src/components` directory.

## Using components

To use the components in your app, import them as follows:

```tsx
import { Button } from "@/components/ui/button"
```
