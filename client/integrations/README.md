# 客户端应用集成

会议、文档入口、身份引导和推送授权由本模块管理。IM SDK 只提供账号生命周期、认证传输和消息协议，不包含这些应用业务。

共享规则在 core 中用 Rust 实现，编译为独立的 integrations.wasm。typescript 提供命令、查询和订阅；hosts 执行网络和媒体操作。Web 在 Worker 中运行，桌面在 Worker Thread 中运行，移动端由 native 的 WASM 载体在后台队列运行。移动载体不依赖 SQLite，也不打开聊天数据库。

每个实例绑定不可变账号。平台通过应用自己的路由白名单复用现有账号的认证传输，外部服务请求不携带聊天凭据。账号关闭时同步拒绝新调用并撤销普通在途 I/O，Rust 随即使旧代次失效；只有内核清理操作可以继续断开媒体和撤销外部会议会话。清理结束或超时后释放载体，迟到结果不能回到旧页面。IM 的 application.event 只交付不透明事件，由应用适配层触发会议刷新。

在仓库根执行 node scripts/build-client-sdk.mjs，同步构建 IM SDK 与本模块，并准备移动 Web 资源。桌面打包将本模块的 dist 单独放入 integrations 资源目录。原生包和配套 JS、WASM 应一起更新。

模块检查命令：

    npm ci --ignore-scripts
    npm run build
    npm test
    cargo test --locked --manifest-path core/Cargo.toml
    cargo test --locked --manifest-path native/Cargo.toml
