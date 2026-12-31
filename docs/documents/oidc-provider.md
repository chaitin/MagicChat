# MagicChat OIDC Provider

MagicChat 作为 OpenID Provider，使用固定版本 `github.com/ory/fosite v0.49.0`。实现范围对应 [OIDC 设计](oidc-design.md) 的身份提供方：发现、JWKS、Authorization Code + PKCE S256、Client ID + Client Secret（`client_secret_basic`）、轮换刷新、UserInfo、撤销、RP 退出、Back-Channel Logout、原生事务引导和受限父登录检查。`sub` 为不可复用的用户 UUID，`sid` 为客户端隔离的父登录引用。

此功能默认关闭。文档模块直接进入独立 MagicDoc 工作台，身份提供方的启用本身不迁移已有正文。MagicDoc 的登录会话、ACL和持续资源保护需以对应部署完成联调；用户/群组目录、当前群组/项目关系检查及文档通知已实现，契约见[集成 API](integration-api.md)；文档资源创建和管理由独立文档服务负责。现有 `external_auth` 仍负责消费外部身份源。

## 管理后台配置

进入管理后台 **设置 → OIDC 身份服务**（`/settings/oidc`）。无需命令或 OIDC 环境变量，配置持久化到数据库，保存后立即生效。

1. 点击「添加客户端」，填写名称、稳定 Client ID，并选择服务类型（通用、文档或会议）。服务类型决定用户委托的权限目录，不根据名称或 Client ID 推断；未设置类型的已有客户端默认通用服务。
2. 登录回调、可选退出后回调及 Back-Channel Logout 地址支持 HTTP 和 HTTPS，必须填写精确地址，不接受凭据、片段或通配符。多个回调每行填写一个。
3. 按需勾选用户和服务访问范围；`openid` 必选，`email` 需要单独批准。默认批准用户 `openid profile` 和服务 `identity.sessions.check`。用户委托与服务能力分别配置。
4. 保存客户端后，服务端自动生成 Client Secret，仅在本次响应和页面中展示一次。将 Client ID 和 Client Secret 保存到接入方后端，认证方式选择 `client_secret_basic`。服务端仅保存 bcrypt 摘要，普通读取及编辑不会返回 Secret 或摘要；接入方无需生成认证密钥或上传 JWKS。
5. 启用服务，将页面展示的 issuer、Client ID 和 Client Secret 配置到 MagicDoc。issuer 由 MagicChat 的公开地址生成，页面不可任意修改。
6. 需要文档通知时，批准通知 scope。来源服务完成资源授权后提交通知标题、格式和目标，本服务核验调用方和投递资格；业务 integration_id 直接使用 Client ID。

升级前使用客户端公钥的登记会保留 Client ID、回调及访问范围，旧认证方式停止接受；页面显示需重置 Secret。管理员点击「重置 Secret」后，将新 Secret 配置到接入方。无法找回已关闭展示页的 Secret，可再次重置。重置会撤销现有授权和关联登录，旧 Secret 立即失效。

服务端在首次启用或登记客户端时自动生成 RSA 签名密钥和随机令牌密钥，保存于数据库。管理接口只返回签名公钥，私钥及令牌密钥不进入浏览器。数据库及备份包含私钥材料，应按服务端凭据管理。当前没有文件配置和生成命令。

客户端支持新增、编辑、启停和删除；Client ID 创建后固定。修改、停用或删除客户端会撤销该客户端的现有授权，并排队发送退出通知；关闭服务撤销全部客户端授权；JWKS 公钥端点继续可用，供接入方校验退出通知。重新启用或登记不会恢复历史令牌或旧 sid。签名密钥轮换由页面执行，旧验证公钥继续保留，现有登录不受影响。

管理员写请求验证现有管理员会话、同源来源及配置版本；过期页面保存返回 409 后刷新配置并清除过期确认操作，管理员重新确认后使用最新版本；编辑表单保留未提交内容。各副本在每次协议请求开始时读取数据库版本，配置更新使用排他锁，协议请求使用共享锁；保存成功后不会再按旧配置签发令牌。配置版本变化时重新构建本副本 Provider，密钥和 sid 在正常更新及重启后保持稳定。

迁移 `00069_oidc_settings.sql` 创建默认关闭的数据库配置；`00068_oidc_provider.sql` 保存授权状态及重放记录；`00070_document_module_settings.sql` 保存文档入口配置；`00071_oidc_parent_batch_index.sql` 为批量会话检查增加索引。Caddy 已转发发现、OIDC 和集成路径，并对 `/oidc/*` 禁用访问日志，避免记录授权码等临时凭据。

### 本地后台开发

运行 `client/admin` 的 Vite 开发入口后，从 `http://localhost:20060`（也支持本地 IPv4/IPv6 回环地址）打开后台；局域网访问可使用 `http://<PUBLIC_HOSTNAME>:20060`。Vite 对 OIDC 管理请求核对 Origin/Referer、Host 和 Fetch Metadata，仅允许回环地址及配置中的 `PUBLIC_HOSTNAME`，将合法请求的来源转换成后端配置的 HTTPS 管理 origin。该 origin 从仓库根目录 `.env` 的 `PUBLIC_HOSTNAME` / `ADMIN_HTTPS_PORT` 读取，环境变量可覆盖；默认是 `https://localhost:1443`。端口固定为 20060，占用时直接报错。

其他来源、跨站请求和非 OIDC 路径不会执行来源转换；生产服务继续执行原有严格来源校验。本地开发不需要在生产服务中放行 HTTP 来源。

### 管理 API

以下接口均要求管理员登录；写请求使用 JSON 和同源 Origin/Referer 或 Fetch Metadata。每次写入携带 `expected_version`，响应包含最新版本、启停状态、issuer、发现/JWKS 地址、签名公钥和客户端列表。

| 端点 | 方法 | 参数 |
| --- | --- | --- |
| /api/admin/oidc | GET | 读取配置，隐藏全部服务端私密材料 |
| /api/admin/oidc | PUT | expected_version、enabled |
| /api/admin/oidc/clients | POST | expected_version、client |
| /api/admin/oidc/clients/:id | PUT | expected_version、client |
| /api/admin/oidc/clients/:id | DELETE | expected_version |
| /api/admin/oidc/clients/:id/reset-secret | POST | expected_version；一次性返回新 client_secret |
| /api/admin/oidc/signing-keys/rotate | POST | expected_version |

client 包含 name、client_id、service_type、disabled、redirect_uris、post_logout_redirect_uris、backchannel_logout_uri、scopes、service_scopes；service_type 支持 general、document、meeting；更新时省略此字段保留原类型。类型变更会移除该客户端的目标委托配置，需重新添加并选择权限。响应另含 secret_configured。创建和重置响应的顶层 client_id / client_secret 为一次性凭据。generation 由服务端管理，调用方传入值不生效。客户端认证摘要由服务端管理，拒绝注入非空 client_secret_hash；JSON 不接受 jwks、明文 client_secret、服务端签名密钥等额外字段。

## 协议和会话

| 端点 | 方法 | 行为 |
| --- | --- | --- |
| /.well-known/openid-configuration | GET | 标准发现 |
| /oidc/jwks | GET | 仅公开验证密钥 |
| /oidc/authorize | GET | 精确回调、必须 openid/state/nonce/PKCE S256，仅 code/query |
| /oidc/token | POST | authorization_code、refresh_token、client_credentials |
| /oidc/userinfo | GET、POST | Bearer 用户 Access Token，按 scope 返回基础资料 |
| /oidc/revoke | POST | 本客户端 Token / 刷新族撤销 |
| /oidc/logout | GET、POST | 验证 ID Token hint；GET 显示确认，POST 检查同源和一次性 CSRF |
| /oidc/resume | GET | 受 Cookie 绑定的一次性登录恢复事务 |
| /api/client/auth/oidc-bootstrap | POST | 原生 Bearer 登录申请事务专用引导码 |
| /oidc/native-session | POST | 消费引导码，建立仅适用本次 authorize 的 Cookie |
| /integrations/v1/sessions/check | POST | 机器 Token 批量检查登记过的 subject/sid |

Token/revoke 只接受 `application/x-www-form-urlencoded`，客户端通过 HTTPS 的 HTTP Basic 提交 Client ID 和 Client Secret（`client_secret_basic`）。构造 Basic 时先分别对 ID 和 Secret 做表单 URL 编码，再用冒号连接并 Base64 编码。拒绝 URL 查询参数、请求体 client_secret、混用认证方式以及 JWT 客户端断言；请求体如带 client_id，必须与 Basic 一致。ID Token 和 Logout Token 为 RS256 JWT，Access/Refresh Token 为随机不透明凭据。ID Token 不能调用集成 API；机器 Token 不产生用户身份。

授权码 60 秒、引导码 30 秒、ID/Access Token 5 分钟。Refresh Token 轮换，重放撤销整个授权族；最长首次授权后 24 小时，并受父登录到期限制。刷新与原生 Access Token 轮换保持稳定 sid。每次用户 Token 使用或刷新都检查账号、父登录和当前客户端批准；退出和停用不等待五分钟 Token 到期。

授权和 Token 写操作使用数据库事务、客户端行锁及单次消费状态；刷新结果和新凭据原子提交。为了防止同一客户端并发重放，v1 会串行执行该客户端的授权/Token 请求；这是一项明确的吞吐约束。数据库仅保存凭据摘要和清理过的请求内容。PKCE 消费暂存至签发阶段，与授权码消费及新令牌写入处于同一回滚边界；已返回签发失败时，可使用相同 Client ID / Client Secret 和原授权码/verifier 重试。授权码或 Refresh Token 重放触发的令牌族撤销仍独立保留。

独立浏览器无登录时进入现有密码、验证码或第三方登录页，成功后恢复原授权事务；`prompt=none` 返回 `login_required`，`prompt=login` 和 `max_age` 要求符合时间条件的新登录。RP 发起退出只撤销 hint 对应的当前父登录，不接受任意用户或 sid 输入。

后台每两秒检查登记的父登录，失效时排队发送签名 Back-Channel Logout；失败通过持久化任务重试，进程崩溃后可恢复。RP 必须验证标准 Logout Token 并保留 jti 重放记录。短租约检查始终是通知漏送时的兜底，不能只依赖退出通知。

## 业务集成接口

通知、资源卡片及目录/关系 API 的契约和测试范围见[接入契约核对](magicdoc-contract-verification.md)。资源服务的实际 ACL 和端到端撤权仍需以部署验收确认。

批准的集成 scope 对应 users、groups、projects、memberships/check、relationships/check、project-relationships/check 和 notifications 等端点。通知仅负责投递，不授予资源权限，来源服务发送前自行校验授权。请求示例见[集成 API](integration-api.md)。

## 原生引导契约

宿主须在已登记 authorize 端点的受信顶层导航中，使用原生网络层携带当前 Bearer 登录调用：

```json
{
  "authorize_url": "https://chat.example.com/oidc/authorize?client_id=magicdoc&...",
  "view_transaction": "host-generated-view-transaction"
}
```

返回 `code`、`expires_at` 和固定 `consume_url`。宿主在同一视图向该地址 POST 表单 `code` / `view_transaction`，再继续标准 OIDC。引导 Cookie 使用 `__Host-`、Secure、HttpOnly、Path=/，绑定完整授权查询（包括 state、nonce、challenge 和精确 redirect_uri），单次消费；不会创建 `user_session` 或完整 MagicChat API 凭据。

接口拒绝 Cookie 认证以及带浏览器 Origin/Fetch Metadata 的申请。页面脚本不能取得原生凭据；宿主仍须执行来源、当前顶层事务及账号存储隔离校验。该事务引导契约已实现，当前独立工作台入口未使用它：原生宿主通过现有文档浏览器子会话在隔离视图建立 MagicChat Cookie，随后进入 MagicDoc 的标准 OIDC 登录。原生 Bearer 凭据只用于受信 MagicChat 接口，文档服务只接收自身会话 Cookie。

## 会话检查契约

机器凭据要求 audience=`magicchat-integrations`、scope=`identity.sessions.check`。单次最多 100 条，只检查本客户端 OIDC 登录登记或受信后端通过 `RegisterParent` 登记的范围，不允许任意 subject/sid 枚举。

```json
{"sessions":[{"subject":"user-uuid","sid":"opaque-client-parent-reference"}]}
```

响应每项带 `active`、`account_active`、`parent_active`、`client_approved`、`parent_valid_until` 和 `valid_until`。未知、已撤销及超范围的引用统一返回 inactive；有效租约不超过请求开始后五秒或父登录截止时间。RP 同时以本地请求开始时间约束租约，不因响应延迟延长有效期。

## 运维与验证

签名密钥在后台点击「轮换密钥」；服务端自动切换新私钥并保留旧公钥。客户端 Secret 在客户端列表点击「重置 Secret」，取得一次性展示的新 Secret 后更新接入方配置；旧 Secret 及现有授权立即失效。编辑客户端会撤销现有授权，用户需重新登录。备份时保留 oidc_settings 与 oidc_records，不要重新生成令牌密钥替代数据库备份。

运行 `go test ./internal/application/oidcprovider ./internal/api/http/oidc ./internal/config ./internal/store` 验证身份协议、隔离、重放、引导和退出。Web 使用 `npm run typecheck`。真实 PostgreSQL 并发测试需要 `POSTGRES_TEST_DSN`；真实 MagicDoc、浏览器及六类客户端仍需联调验收。

已过期普通授权记录可在运维任务中清理；不要在 expires_at 前清理已消费 Refresh Token 墓碑。授权/刷新记录当前未自动清理；过期的集成速率和项目候选记录会在请求时清理。通知回执不得按 Token 到期清理，批量回执至少保留 30 天。按活跃授权量监控 oidc_records 增长。账号、关系、文档 ACL 与资源通路的十秒失效目标须与 MagicDoc 实测，不能用 OP 登录成功代替完整授权验收。

## 验证范围

身份验证覆盖授权码与 PKCE、刷新轮换和重放、scope/audience、父登录、跨客户端隔离、Secret 管理、配置并发和私密字段隔离。配置写入失败不能改变版本或签发部分凭据。

原生视图验证覆盖标准登录与第三方重新认证、提供方变更、同源 issuer Cookie、编辑器凭据隔离和保存保护。通知验证覆盖用户/服务 Token 区分、逐目标失败、基础设施错误重试、跨实例幂等和提交后发布。

退出确认页使用同源 Referrer 策略保留表单 Origin，CSP 的 form-action 只允许 self 与本次精确登记的回调来源。可选浏览器测试：

```sh
OIDC_BROWSER_TEST=1 go test ./internal/application/oidcprovider -run '^TestBrowserLogoutConfirmation$' -v
```

完整环境、结果和复测方法见[契约与性能验证](magicdoc-contract-verification.md)。资源服务的持续鉴权及已打开编辑器撤权仍需部署验收。
