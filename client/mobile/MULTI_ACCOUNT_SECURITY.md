# Mobile 多账号发布安全与隔离基线

Android 和 iOS 共用 SDK 账号管理器；JS 不维护旧版凭据库、业务数据库或第二条消息长连接。

- 账号与缓存以服务器 ID、规范化地址和用户 ID 隔离。以活动 SDK 实例为准，不能用当前选中的服务器或实体 ID 代替完整身份。异步回调还要核对实例，防止同账号重开后旧回调生效。
- `AuthenticatedTarget` 只允许 `id`、`url`、`userId`。token/Authorization 不得进入 target、业务模型、Query key、SQLite、AsyncStorage、deep link、Push payload、本地通知、错误或日志。
- 日志或错误边界使用 `redactSensitiveValue`；来自非 TypeScript 边界的 target 使用 `assertSafeAuthenticatedTarget`。会话凭据只由原生 SDK 安全存储和认证传输使用。
- 生产认证 HTTP 与 WebSocket 仅允许 HTTPS/WSS。唯一例外是调用者明确启用开发模式且 host 为 `localhost`、`127.0.0.1` 或 `[::1]` 的 HTTP/WS；不能用环境隐式放宽任意主机。
- Mobile 能力响应默认按 native/no-Origin 请求处理。服务端能力响应不得使用 `Access-Control-Allow-Origin: *`；浏览器 Origin 默认拒绝，仅允许显式配置且精确匹配的可信 Origin，并只暴露必需 Header。普通 Web 登录响应不得含 token。
- 保留现有不透明随机 Session、服务端 hash 存储及有效期语义，不引入 JWT；业务缓存不保存原生认证凭据，也不自行签发认证 Token。

`tests/multi-account-boundary.test.ts` 检查作用域、传输和历史样本结构；`tests/sdk-accounts.test.ts` 验证切号、重登、失权与离线恢复；`tests/runtime-imports.test.ts` 检查两端不重新引入旧业务。
