# 会议接入部署

数据库先应用全部迁移再升级副本。迁移 70/71 属于模块设置及 OIDC 批量索引，会议通知迁移使用 72–77，会议模块配置使用 78，不复用版本号。

## 配置

进入管理后台 **设置 → 功能模块**（`/settings/modules`），填写“会议服务地址”。地址支持 HTTP 和 HTTPS，仅包含协议、主机和端口，例如 `https://meet.example.com`。客户端需能直接访问该地址。

HTTPS 聊天页面无法嵌入 HTTP 会议页面。Web 和移动 Web 会显示独立窗口入口，也可将会议地址配置为 HTTPS 后继续嵌入。

地址留空并保存后，Web、桌面和移动端隐藏通话、发起会议、会议记录操作及来电设置入口，已有聊天记录保留。客户端启动、回到前台及每三十秒刷新配置；进行中的通话仍可离开或挂断。保存配置无需重启服务。

环境变量只提供尚未保存模块配置时的默认值。后台保存的地址（包括显式留空）优先于环境变量：

| 变量 | 用途 |
| --- | --- |
| MAGICMEET_PUBLIC_URL | 初始会议站地址，格式与后台配置一致 |
| RTC_ENABLED | 是否启用环境变量提供的初始地址；不限制后台保存的配置 |
| RTC_MAX_NOTIFICATION_DELIVERIES | 本地来电投递队列上限 |

本服务无需会议专用内部监听。会议服务调用公开 issuer 下的 OIDC 集成 API，使用独立获批的服务 Token；内部命令入口不会被反向代理成任意 URL 转发。

## OIDC 登记

在管理端登记精确的登录回调、退出回调及通知 scope。群成员检查依据操作者当前成员资格。批准以下服务范围：

- identity.sessions.check
- directory.memberships.check
- directory.relationships.check
- notifications.events.send

独立站用户登录批准 openid profile、directory.users.read、directory.groups.read 和 messages.notifications.send，以支持用户/群组选择与普通私聊打开。第三方普通消息使用 messages.notifications.send，文档卡片使用 messages.documents.send，由来源服务先检查资源授权。具体协议见[集成 API](../documents/integration-api.md)。

## 运行行为

未配置会议站地址时，各端会议入口隐藏。Web 与移动 Web 在聊天界面内加载会议页，并提供独立窗口入口。会议站自动允许其 OIDC issuer 所在的聊天站嵌入，浏览器还需授予摄像头、麦克风及屏幕捕获权限；第三方 Cookie 或登录弹窗受限时使用独立窗口。

桌面使用独立、账号隔离的会议窗口。原生手机端加载会议站提供的 `/embed/native` 页面，原生通话运行时保持后台媒体和系统接听能力。更新客户端前先部署支持该页面及 v1 容器桥接的会议站；页面加载失败或进程回收时可重试，原生通话不因页面重载而结束。

进行中的原生会议固定其服务地址，配置变更不会将凭据续期或离会请求发送到其他服务。账号切换关闭旧会议容器、运行时和登录会话。

## 客户端构建

各客户端独立安装与构建，不需要会议服务源码、子模块或外部客户端包。Web 和桌面端只加载配置的会议页面；原生手机端的通话运行时位于 `client/mobile/src/domain/rtc`，负责后台连接、恢复和媒体策略，平台适配位于 `client/mobile/src/features/rtc`。

在对应客户端目录执行：

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
```

Web 和移动端使用 pnpm 10.32.1，桌面端使用 pnpm 11.1.3。CI 和 Web Docker 构建仅使用本仓库源码及各端锁文件，不拉取会议服务源码。
