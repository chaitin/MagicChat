# 点报 Web

## SDK 聊天和通讯录

Docker 镜像默认构建并启用 SDK。本地 Vite 在存在 `client/sdk/dist` 时默认启用，否则会提示并构建旧版；显式指定 `VITE_USE_CLIENT_SDK=true` 可避免缺少 SDK 时误发旧版。请先构建当前源码，不要复用旧的 0.19.0 安装包。使用 Node 24+、pnpm、Rust 1.90+（含 wasm32-unknown-unknown），从仓库根目录执行：

```sh
cd client/sdk
npm ci
npm run build
cd ../web
pnpm install --frozen-lockfile
VITE_USE_CLIENT_SDK=true pnpm dev
```

仅在本机 localhost、127.0.0.1 或 HTTPS 下使用。开发代理默认转发至本机 20080 端口，可用 TARGET 指定配套服务端。主窗口需 Web Locks、OPFS 和模块 Worker，首次打开及刷新需联网恢复 Cookie 身份。不要混用不同开关的窗口。独立文档和任务页不启动聊天 Worker，同源第二个聊天窗口提示关闭已有窗口。第三方登录保留服务端跳转，返回后通过 SDK 恢复身份。

聊天主窗口由 SDK 处理会话列表、文字/Markdown/链接、已读、置顶、免打扰、引用定位和双向翻页。切回旧版前先联网确认待发消息已送达；不要清除站点存储或在旧版重发待发内容。

### 当前接入范围（2026-12-17）

- 卡片、名片和其他消息一样先进入本地发送队列。全局搜索中的聊天记录和历史附件列表查云端，需要联网；视频优先播放已下载的副本，未缓存时仍通过临时地址按范围播放。
- 草稿按账号和会话写入 SDK，保留提及和引用。Web 同时保留七天有效的列表快照，用于侧栏和页面退出；打开会话时采用较新的草稿，延迟返回的读取不会覆盖本次编辑。草稿不跨设备同步。
- 本人昵称、头像、应用创建与编辑、应用头像、接入信息、密钥轮换和删除均经 SDK。群与项目关联使用 SDK 业务请求。请先升级配套服务端，旧服务端缺少群项目读接口时会提示重试。
- 好友模式的用户查找和申请管理仍使用原业务接口。项目、任务、文档的独立业务页面、协同编辑和语音识别不使用聊天 Worker 代替各自的协议。

### 分阶段接入记录

第六阶段（2026-12-17）：单聊和应用会话的输入状态由 SDK 续报和清除。输入框失焦、草稿清空、切换会话或窗口转入后台时停止上报。SDK 筛选实时新消息，Web 沿用声音和桌面通知偏好；窗口可见且聚焦时，当前会话不弹桌面通知。点击通知可进入对应会话。桌面通知需要浏览器授权，关闭页面后不提供后台推送。

第五阶段（2026-12-17）：聊天主窗口通过 SDK 处理群管理、成员列表、话题列表与详情、创建与参与话题、归档话题，以及消息撤回、表情回应、投票和转发。群操作已成功但资料尚未同步时，只刷新资料，不重复提交命令。转发部分失败时，在原对话框重试只发送到失败的会话，并复用原操作 ID。项目与群的关联、应用管理仍沿用原接口。

第四阶段（2026-12-17）：目录、用户、应用和群资料通过 SDK 读取和订阅。请先按上面的步骤重新构建 SDK。若旧服务端未在 V2 目录提供模式，Web 额外读取旧目录接口确认好友或组织模式，不合并两份名单。好友搜索和申请、应用管理仍沿用原接口。

第三阶段（2026-12-17）：文件、图片、视频和语音由 SDK 暂存并排队。待发占位只表示本机已受理，失败请点击消息上的重试按钮，保留原消息 ID。图片展示、语音播放和文件下载使用 SDK 缓存，未缓存时需要联网。图片可能经过服务端转码，发送成功不代表已有可离线查看的副本。视频播放沿用临时地址按需读取，避免打开会话就下载完整视频。

```sh
# 在 client/web 执行。测试使用隔离 HTTP/WS 对端及真实 Worker。
VITE_USE_CLIENT_SDK=true pnpm build --outDir dist-sdk
CHROMIUM=/path/to/chromium node scripts/sdk-browser.mjs
# 使用真实 Go 路由、内存 SQLite 和两个隔离浏览器账号；不连接部署数据库
(cd ../sdk && SDK_WEB_TEST=1 CHROMIUM=/path/to/chromium npm run test:server)
# 显式关闭开关，重新构建旧版
VITE_USE_CLIENT_SDK=false pnpm build
```

Docker 构建 deploy/caddy/Dockerfile 时使用 BuildKit。独立阶段构建 SDK，版本化资源随 Web 一起部署，不依赖本地构建产物。回退时传入 `--build-arg VITE_USE_CLIENT_SDK=false` 重新构建，不是运行时变量。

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
