# 项目文档目录

从[项目总览](../README.md)了解产品；开发与运维按下面的主题进入。持久文档说明当前设计、协议、配置、操作方法和必要的决策依据。

## 客户端（clients/）

- [应用组合消息设计](clients/app-message-design.md)：组件协议、选择隐私、资源权限、转发与兼容规则。
- [应用组合消息接入说明](clients/app-message-integration.md)：模块分工、观察与分页生命周期、缓存升级和资源配额。
- [会议工作台与消息卡片](clients/meeting-workbench-design.md)：模块导航、创建与参会窗口、跨端布局及结构化卡片展示。
- [共享 SDK 设计](client-sdk-design.md)：Rust/WASM、Interface、Host、同步和可靠发送边界。
- [文档、会议与推送接入](clients/integrations.md)：共享内核、现有账号接入、平台承载、构建及迁移兼容。

## 音视频宿主接入（rtc/）

| 文档 | 查什么 |
| --- | --- |
| [宿主接入设计](rtc/design.md) | 会议页面容器、原生桥接、聊天关系与通知边界 |
| [部署与切换](rtc/deployment.md) | 模块地址、会议页面部署、OIDC 登记与源码构建 |
| [宿主验证指南](rtc/testing.md) | 本仓库服务端和 Web／Electron／移动端验证 |

## 文档协作（documents/）

| 文档 | 查什么 |
| --- | --- |
| [MagicDoc接入、迁移与验收](documents/integration.md) | 当前模块配置、身份接入、迁移方向与发布边界 |
| [客户端文档工作区](documents/clients.md) | 各客户端打开、分享、导出与账号隔离行为 |
| [OIDC身份服务配置](documents/oidc-provider.md) | 已实现的 Provider、Client ID / Secret 配置及接口 |
| [MagicDoc业务权限与委托接入](documents/magicdoc-delegation.md) | 19 项业务 scope、组合权限及认证契约对齐边界 |
| [OIDC与文档授权设计](documents/oidc-design.md) | 身份、文档权限、关系租约、通知与迁移的职责边界 |
| [集成 API](documents/integration-api.md) | 目录、批量会话/群关系、通知及错误契约 |
| [契约与容量验证指南](documents/magicdoc-contract-verification.md) | 接口约束、容量验证方法与端到端验收边界 |
| [文档迁移命令](../tools/document-migration/MIGRATION.md) | 数据与权限映射、冻结导入、完成确认及失败恢复 |
| [离线迁移工具](../tools/document-migration/README.md) | 旧协作状态解码和格式转换工具 |

## 服务端（server/）

- [OIDC跨服务用户委托设计](server/oidc-service-delegation.md)：独立委托模块的协议与安全边界，采用预登记 DPoP、Token Exchange 与独立检查撤销。
- [用户委托部署与验证](server/oidc-service-delegation-operations.md)：默认关闭、PostgreSQL 防重放固定、人工恢复与验收范围。
- [会议业务委托 Scope](server/meeting-delegation-scopes.md)：15 项会议控制权限、组合请求和媒体/设备边界。
- [对话状态设计](server/conversation-status.md)
- [用户资料缓存与活动时间合并](server/account-cache.md)
- [消息分区设计](server/message-partitions.md)

## 推送（push/）

- [手机推送运行监控](push/operations.md)
- [JPush Android真机验证](push/jpush.md)
- [公共Push Gateway](../push-gateway/README.md)与[管理前端](../push-gateway-web/README.md)

## 开发入口

- [第三方应用接入指南](../APPLICATION_DEVELOPMENT.md)与[OpenAPI](../api-docs/swagger.json)
- [Web客户端](../client/web/README.md)、[桌面客户端](../client/desktop/README.md)、[移动客户端](../client/mobile/README.md)
- [移动端多账号安全设计](../client/mobile/MULTI_ACCOUNT_SECURITY.md)
- [官网开发与部署](../homepage/README.md)

## 维护约定

同类文档按主题集中到 `rtc/`、`documents/`、`push/`、`server/`，本目录只保留总索引；各模块README仍放模块内。新增文档优先补充现有主题文件，跨主题内容使用相对链接。

文档按主题描述当前有效的设计和使用方式。评审问题与修复应归并到对应职责、状态约束、错误处理或操作步骤中，不按轮次追加。历史版本差异仅在影响升级、兼容或恢复时保留；待实现能力明确标注边界。

验证说明保留可重复执行的方法、验收场景和必要限制。只有支撑容量配置或设计取舍的性能结论才进入文档，并说明适用条件；不持久保存测试计数、逐次通过记录、终端输出或临时联调过程。

原始数据、日志和生成报告放在不持久化的 artifacts/，脚本缓存放 tmp/。文档示例使用占位域名和配置，不记录测试服务器地址、凭据或其他私密信息。许可证、第三方声明、API 定义和模块开发说明按各自用途保留。
