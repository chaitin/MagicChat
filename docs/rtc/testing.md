# 音视频宿主验证指南

本仓库验证原生 OIDC 自动登录、统一通知、聊天卡片、来电通知和客户端宿主。接入模型见 [宿主设计](design.md)，配置见 [部署说明](deployment.md)。本服务没有内置会议引擎或 SFU。

## 本地检查

```sh
cd server
go test ./...
go test -race ./internal/application/rtchost ./internal/application/rtcintegration ./internal/application/mobilepush ./internal/api/http/client
```

迁移测试使用隔离 PostgreSQL：`POSTGRES_TEST_DSN` 配置后运行 `go test ./internal/store -run TestPostgresRTCUpgradePreservesPushMigrationHistory -count=1`。验证开发期会议状态表已移除，本地偏好表已删除，通知、邀请镜像和推送历史保持可用。

在 Web、桌面和移动端各自目录冻结安装、执行类型检查及测试，不需要子模块或外部源码。原生运行时测试覆盖状态转换、接听、重连和媒体生命周期；浏览器媒体与会议组件由会议站自身验证。Web/移动 Web 验证页面嵌入、最小化保留连接、来源校验和离会确认；桌面验证独立会议窗口、隔离登录及媒体权限。原生端验证服务页面桥接、系统来电、配置变更后的续期和媒体生命周期。

Android WebView 消息与权限回归在已启动的模拟器上运行（工作目录为 `client/mobile/android`）：

```sh
./gradlew :magicchat-rtc-system:connectedDebugAndroidTest \
  -Pandroid.testInstrumentationRunnerArguments.class=cloud.baizhi.rtc.MeetingWebViewMessageTest,cloud.baizhi.rtc.MeetingWebViewPermissionTest
```

消息用例运行真实 Chromium WebMessage 回调，验证主框架上报含路径和查询参数的完整地址，子框架不能冒用主文档地址。权限用例先授予测试应用录音和摄像头权限，再验证会议 WebView 仍拒绝页面捕获，同时检查其他 WebView 的权限行为。桥接单元测试另覆盖严格来源及路径校验、文档重载后的请求序号恢复，以及旧文档异步应答的丢弃。

## 视频小窗验收

Web 和移动 Web 的测试覆盖来源校验、进入小窗后 iframe 持续挂载、拖动取消与视口边界、返回及会议结束后的布局恢复。可视视口回归在布局视口不变时模拟键盘引起的缩小和平移，验证窗口完整可见、反复开关后的原位恢复、轻触不改位置及主动移动后保留新位置；浏览器布局检查覆盖视频小窗随可视区域缩小并保持比例。桌面窗口测试覆盖原窗口复用、置顶、屏幕坐标、原尺寸恢复、专用 IPC 的参数与主框架校验。原生测试覆盖小窗与聊天交互并存、安全区域与旋转后的拖动边界、主画面选择、单视频订阅和完整布局恢复。

运行检查使用持续变化的视频，确认切换小窗前后主视频视图及页面容器保持，解码帧数持续增长，聊天输入可用。桌面检查实际会议窗口和预加载桥，覆盖约 960 × 640 完整窗口与 360 × 203 置顶小窗之间切换及位置恢复；同时检查严格 CSP 下的宿主标题栏、页面重载和服务页面接管标题栏。macOS、Windows 和 Linux 按各自窗口系统分别验收。

Android 和 iOS 分别检查进入小窗、轻触控制、自动隐藏、拖动不误触、聊天输入、软键盘避让、返回完整会议及语音浮条恢复；视频保持比例，连接不中断，返回后恢复人物视频。桥接另使用配置的 /embed/native 页面验证就绪握手、麦克风和扬声器命令、页面重载及小窗切换后的继续操作，不能出现页面未连接或通信超时提示。

合成视频、隔离媒体呈现和页面桥接分别验证不同边界，完整流程还须覆盖账号登录、跨服务授权、系统推送及设备后台行为。

## 双服务联调

使用获批版本的预构建会议服务二进制，配置隔离的 `POSTGRES_TEST_DSN`、`LIVEKIT_TEST_URL`、`LIVEKIT_TEST_API_KEY`、`LIVEKIT_TEST_API_SECRET`，从本仓库根执行：

```sh
python3 scripts/test-meet-joint.py --meet-binary /path/to/meeting-service --meet-static-dir /path/to/meeting-web --recovery
```

测试运行真实身份 Provider、公开 HTTPS、原生 OIDC 自动登录、消息和通知接收，以及独立会议服务和 SFU。覆盖幂等、跨入口忙线、服务重启、身份服务故障、邀请资格、结束取消、父登录退出和签名注销。未配置环境变量时会跳过，常规测试通过不代表完成真实媒体验收。

`--soak 60m` 运行 100 人语音及视频媒体检查；`--components-ready /tmp/rtc-components.json` 提供浏览器/Electron 宿主夹具；`--mobile-ready /tmp/rtc-mobile.json` 配合 `RTC_MOBILE_TEST_NONCE` 提供原生应用夹具。本机使用 iOS/Android 模拟器运行客户端。

## 发布场景

- 未配置或清空会议服务地址：各端通话、发起会议、会议记录操作和来电设置入口隐藏，历史消息保留；后台保存地址后无需重启，客户端刷新配置后恢复入口。
- 远端暂时不可用：返回可重试错误，禁止回退到本地引擎。
- 主体和账号 ID 不同：成员操作、系统来电名称及聊天头像按正确身份解析，访客不进入账号资料查询。
- 多副本事件：各副本独立消费持久事件，私聊卡片仅向自身会话成员广播。
- 邀请更新：保留原 UUID、通知和截止时间；版本乱序及重复不恢复终态邀请。
- 通知故障：关系或数据库暂时故障重试，明确拒绝才抑制；接听路由使用当前邀请人。
- 退出、撤权、恢复和接管：媒体连接仍由会议服务裁决和清理；聊天服务只维护自己的认证与通知资源。

统一通知回归验证用户/服务 Token 隔离、内容与操作键绑定、按目标重试、来源服务提交文档内容及提交后发布。双服务联调需覆盖 OIDC 通知入口、原生直接登录、重启恢复、邀请取消和父登录撤权；常规测试不代替真实媒体或真机验收。

原生自动登录回归覆盖：当前账号绑定、错误 verifier/state、一次性凭据重放、跨设备 Bearer、异步登录结束时账号切换、退出后的旧 Token、父登录撤销与服务重启恢复。移动端生产 Provider 的系统接听回归使用独立会议 Token，会议过期不会误注销聊天账号。

真实媒体最小复测在上述双服务命令前设置 `MAGICMEET_JOINT_NATIVE_MEDIA=1`，运行两个实际 SDK 客户端的语音和视频收发及离会清理；此项不代表模拟器或真机完整验收。
