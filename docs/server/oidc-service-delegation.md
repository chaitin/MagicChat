# OIDC 跨服务用户委托设计

状态：提供方实现已落地，委托默认关闭；真实目标接入、部署故障恢复及容量验收仍需按发布流程完成。部署配置与验证范围见 [部署与验证](oidc-service-delegation-operations.md)。本文约定 MagicChat 提供方行为。现有契约见 [OIDC Provider](../documents/oidc-provider.md) 和 [集成 API](../documents/integration-api.md)。

## 目标与首版边界

用户完成现有 OIDC 登录后，来源服务后端可在管理员批准的范围内，代表用户调用目标服务 API。已登记来源可代表当前登录用户访问全部已启用目标，各目标继续决定资源 ACL 和业务权限。

在现有身份服务中新增职责独立的委托模块，复用用户、客户端 Secret、客户端认证、原用户 Token 验证及密钥设施。业务 scopes 只进入目标资源配置、快照和委托 JWT，不修改原 OIDC Session、登录 scopes、Refresh Token 或普通父登录登记。

首版保留以下约束：

- 仅支持已登记的机密客户端后端、本 Provider 签发给来源客户端的用户 Access Token、单目标 audience，不允许多跳交换。
- 通过回调来源自动同步公钥的 DPoP 约束调用方，交换仍要求 Client ID / Secret；不提供 Bearer 降级，不要求 mTLS。
- 授权以来源登记、目标资源允许范围和来源授权建立时的权限快照共同决定，目标仍检查用户 ACL。
- 目标使用最长五秒的在线授权租约。保留这一撤销时效，不以精简设计为由延长。
- 只覆盖能独立鉴权、具有明确执行超时的普通 HTTP 操作；长连接、流式协作、媒体和脱离用户授权的后台任务另行设计。

首版不实现独立委托登录会话、HMAC sid 密钥、委托退出投递、来源撤销镜像、自动接入审批平台或通用存储故障切换框架。采用固定 PostgreSQL 存储及人工故障恢复流程。

```mermaid
flowchart TD
  U["用户完成 OIDC 登录"] --> O["原来源授权"]
  O --> B["来源绑定与目标快照"]
  O --> S["来源服务后端"]
  S -->|"用户 Token、Secret、DPoP"| T["现有 /oidc/token"]
  B --> T
  T --> J["单目标委托 JWT"]
  J --> A["目标 API 验证 DPoP"]
  A --> C["委托检查与目标 ACL"]
```

## 授权与服务身份

### 来源与目标登记

来源后端登记为 sender 后，可代表本 Provider 已认证的当前用户访问任意已启用的目标资源，无需配置 source → target 定向策略或额外的用户 UUID 名单。每次交换仍须提供签发给该来源客户端的用户 Access Token、Client ID / Secret、受信 DPoP 证明及 nonce，不能指定其他用户或访问其他来源的授权。此模式允许来源在用户授权有效期内代表用户行动，不证明每次请求都由用户当场点击。

管理员在接入客户端中选择服务类型：`general`（通用）、`document`（文档）或 `meeting`（会议）。服务类型决定权限目录和服务端校验，不根据显示名、Client ID 或 Audience 推断；同一类型可以登记多个客户端。未设置类型的已有客户端按通用服务处理，既有明确配置的权限保留。类型变更会移除该客户端的目标委托配置并推进资源版本，需重新添加目标和选择权限，旧目标授权不会恢复。

管理员在目标资源上配置启用状态和业务 scopes 上限，audience 由目标 Client ID 加 `-api` 自动生成。目标按路由固定核对 scope，再执行用户 ACL；已停用用户、过期父登录、失效来源授权或未登记来源仍不可委托。普通登录 scopes 与机器 scopes 保持原有含义。

scope 名称使用服务命名空间，不允许星号、隐式继承或映射成管理员身份。扩大某个 scope 的业务含义必须使用新名称并重新批准。目标按路由和操作固定映射 scope，再执行资源 ACL。

### 标识与生命周期

| 标识 | 含义 |
| --- | --- |
| source_client_id / target_client_id | 原 OIDC Client ID，分别标识来源和目标 |
| client_instance_id | 服务端为每次客户端登记生成的不可复用 UUID，删除后同名重建不同 |
| source_grant_id | 验证后来源 Fosite 请求的 GetID()，授权码兑换与刷新间保持稳定 |
| subject / sub | 不可复用的用户 UUID |
| audience | 唯一目标 API 标识，例如 meeting-service-api |
| sid | 每条目标授权生成的 32 字节随机值，以 64 位十六进制表示；仅为关联引用 |
| jti / token_id | 单个委托 JWT 的随机唯一标识，与 DPoP proof jti 分开 |
| credential_generation | 同一客户端内的凭据失效版本，Secret 重置或停用时推进 |
| dpop_jkt | 来源自动同步公钥的 RFC 7638 SHA-256 指纹 |

来源绑定以 `(source_client_instance_id, source_grant_id)` 唯一定位，同时保存原 Client ID、用户、根登录和来源 generation。不同授权不能按用户或普通 sid 合并。用户、来源授权、父登录、来源身份和安全版本全部由服务端验证后取得，不能由业务请求注入。

client_instance_id 在创建或存量迁移时由服务端生成，普通编辑、Secret 重置和停用后重新启用保持不变；客户端删除后重新创建必须生成新值。它与 credential_generation 保存在原客户端登记中，管理端只读，不进入原 OIDC Session 或 Token 格式。委托配置、快照及密钥归属固定到实例，禁止按同名 Client ID 自动继承。

## 配置与管理

### 配置结构

委托配置独立保存，引用现有客户端和 Secret，不复制认证摘要。以下为管理接口的可编辑部分，实例绑定和安全版本由服务端生成并以只读视图返回：

```json
{
  "enabled": false,
  "senders": [
    {"client_id": "document-service"}
  ],
  "resources": [
    {
      "client_id": "meeting-service",
      "enabled": false,
      "scopes": ["meetings.read", "meetings.create"]
    }
  ]
}
```

来源和目标须已登记且启用；首版拒绝同客户端自交换。Audience 由服务端按目标 Client ID 加 `-api` 自动确定，例如 `meeting-service` 对应 `meeting-service-api`、`magicdoc` 对应 `magicdoc-api`。后台没有 Audience 输入框，管理请求无需提交 audience，GET 保留只读派生值；提交的旧自定义值不会生效。派生值不得与已有 OIDC Client ID 或 magicchat-integrations 冲突。目标 scopes 必须是非空精确集合。来源和目标固定到当前客户端实例，任何实例缺失或不匹配均拒绝交换和续租。

群成员事实用于目标的资源 ACL 校验；仅当目标在快照建立时及当前均具备 `directory.memberships.check` 机器 scope，才允许核验委托用户的当前群成员关系。不授予主站通知、通讯录枚举或其他身份能力。

### 复用管理员路径

GET /api/admin/oidc 增加 delegation、delegation_version，返回各客户端实例以及委托配置当前绑定的实例和失配状态。PUT /api/admin/oidc 严格识别以下互斥模式：

| 模式 | 请求字段 | 行为 |
| --- | --- | --- |
| 原 OIDC 开关 | expected_version、enabled | 保留原语义 |
| 委托配置 | expected_version、expected_delegation_version、delegation，可选 reapprove_clients | 只修改委托配置，不调用原 SaveClient / revokeClient |

两个版本在事务内分别核对原客户端登记及委托配置的并发变化，冲突返回 409；成功返回最新版本。无需再提交完整客户端实例映射。混合模式、缺少版本、重复或未知字段返回 400；沿用管理员认证、同源校验、请求体上限和严格 JSON 解码。委托保存不推进原 OIDC version。

普通保存保留既有实例绑定，不能因同名客户端重建而换绑。管理员界面展示失配的 来源和目标资源；明确执行“重新批准”时，在同一 PUT 中用 reapprove_clients 列出本次确认的新登记 Client ID，并完整提交受影响配置。名单仅接受当前确实失配的客户端，不允许注入实例值；双版本校验保证确认期间登记未变化。

重新批准在一个事务中失效旧实例的关联配置、固定新实例、为受影响来源和资源分配全新安全版本；没有选择的失配引用继续不可用。受影响目标资源保存为关闭状态，新 sender 只能使用当前回调来源同步的新公钥，旧密钥不能迁移。管理员完成对应部署联调后可正常启用，不要求先删除保存再新建保存，也不恢复旧来源快照。该操作及其影响写入管理审计。

接入验收作为发布材料保存，记录来源/目标实例、部署版本、issuer、audience、时间和结论。启用前由实施人员核对，首版不实现报告上传、自动报告匹配或运行时审批门禁；服务端仍强制校验配置、实例、密钥和授权状态。

### 安全版本与失效范围

维护全局 activation_generation、每资源 resource_generation 和每来源 sender_generation。来源快照的 activation_generation 合并当前全局版本与来源版本，并带 `registered_clients:` 模式前缀，旧定向策略模式的快照不能复用。服务端生成且不复用，删除重建不能恢复历史值；显示名称及相同内容保存不改变安全版本。

| 变化 | 处理 |
| --- | --- |
| 增加目标业务 scope | 不扩大已有快照，新能力须建立新的标准 OIDC 来源授权 |
| 移除来源或重新绑定来源实例 | 推进该来源 sender_generation，使其旧授权不可恢复 |
| 更换目标客户端、移除 scope、关闭资源 | 推进 resource_generation，使发往该资源的旧目标授权失效 |
| 委托模块关闭或委托签名密钥轮换 | 推进 activation_generation；恢复后要求新来源授权 |
| 原客户端回调、显示名或基础 scope 编辑 | 保持原 generation 和来源撤销语义，不额外撤销其入站资源委托 |
| 客户端停用或 Secret 重置 | 推进原 credential_generation，失效其来源授权及旧入站资源快照，退休旧凭据版本下的来源 DPoP 密钥 |
| 客户端删除后同名重建 | 实例不同，旧批准不继承，需显式重新批准和新来源授权 |
| 添加 DPoP 轮换密钥 | 不影响其他活动密钥和已签发 Token |
| 退休 DPoP 密钥 | 只阻止绑定此 jkt 的 Token 继续续租，不允许重新启用同一 jkt |
| 委托 JWT 签名密钥轮换 | 移除全部旧签名密钥及验证公钥，仅发布新公钥，现有来源委托授权和令牌失效 |

目标仅编辑自己的普通 OIDC 配置时，其检查机器 Token 可能需重新获取，但不改变入站委托批准。Secret 重置同样不替换客户端实例；使用同一实例的新凭据和批准密钥可清理旧 Token。安全版本失配直接阻止续租，无需逐行同步撤销；恢复配置不能复活旧目标行。

## 来源绑定与权威检查

### 建立权限快照

在原 /oidc/authorize 成功生成授权码的事务内增加可选钩子：模块关闭时跳过；开启时保存来源绑定及当时全部已启用目标的权限快照。没有已启用目标也记录空绑定，防止后续新增配置给旧授权自动补权。

快照保存用户及来源绑定、目标 scopes、群成员核验资格、登记来源 `registered_clients`、配置审计版本和安全版本。有效期沿用首次授权后最多 24 小时及父登录截止。每个新目标快照生成独立随机 sid，存入目标行；不调用 RegisterParent，不写普通 parent 或用户会话，不生成 HMAC sid，也不建独立会话表。原用户接口、通知 actor_sid 和普通父登录检查必须拒绝这些 sid。

钩子写入位于一个 savepoint 内，全部成功才随授权码提交。局部失败且原事务健康时回滚全部委托写入、告警，普通登录可继续；本次无委托资格。局部操作使用有界锁等待/语句预算，正常返回前恢复局部设置；不能取消整个父事务来模拟局部超时。数据库断开、事务超时或恢复失败按原授权失败处理，在实际 PostgreSQL 与驱动上验证。

已有授权、无绑定或钩子失败时拒绝交换，不能在交换或刷新时补建快照。来源可受控地重新走一次标准授权，已有登录按原 SSO 规则复用；仍无绑定则停止自动恢复，避免无限登录循环。当前 Fosite 在兑换和刷新间保留请求 ID，升级时须回归验证；重复钩子不能覆盖已有快照或撤销状态。

### 原授权是生命周期权威

OIDC 模块提供只读、可批量的 CheckSourceGrant，交换和每批委托检查必须使用：按来源 Client ID、实例、请求 ID、用户、根登录和 generation 定位原 access/refresh 状态，至少存在一份 active 且协议未到期的 Access Token 或 Refresh Token 才有效。不能使用授权码、openid、pkce、已消费 refresh 墓碑或其他授权的凭据充数，也不能用 oidc_records 清理时间替代协议到期。

正常刷新在一个事务中停用旧凭据并建立新凭据，主库一致视图应看到完整旧状态或新状态；真正授权族撤销使相关 access/refresh 失效。账号、父登录、客户端实例和版本仍须核对，读取失败返回服务错误。

委托模块不维护原授权族 active/revoked 镜像，不向 RevokeRefreshToken / RevokeAccessToken 加同步写入和重试任务。来源显式撤销、重放撤销、退出和停用由原权威状态使后续检查失败；仅独立目标撤销及单 jti 撤销保存在委托表中。普通刷新不撤销快照、不延长绝对截止，原撤销也不因委托写入故障回滚。

## Token Exchange 与 JWT

### 既有路径分派

| 端点 | 委托扩展 |
| --- | --- |
| /oidc/authorize | 原登录与 scope 校验之后建立来源绑定 |
| /oidc/token | 按 Token Exchange grant 分派独立处理器 |
| /integrations/v1/sessions/check | 有 token_id 时分派委托检查，无此字段保留旧行为 |
| /integrations/v1/memberships/check | 有 token_id 时先检查委托与上下文批准，再查群关系 |
| /oidc/revoke | 委托 JWT 走独立单令牌或单目标撤销 |
| /oidc/jwks | purpose=delegation 仅返回委托公钥，无参数或 purpose=oidc 返回原公钥 |

不增加 HTTP 路径。分派层须在原 RegisterManaged 的 run / Manager.WithProvider / Atomic 之前识别交换与委托撤销，才能执行事务外预检。旧授权码、刷新、机器 Token 和不透明 Token 撤销保留原包装器、客户端认证及事务语义。旧三种 grant 收到 DPoP 头时明确拒绝，不能静默签发 Bearer；交换使用独立调用代码，不给原 OIDC SDK 全局启用 DPoP。

### 请求与批准

```http
POST /oidc/token
Authorization: Basic <来源客户端凭据>
DPoP: <来源私钥签名的本次证明>
Content-Type: application/x-www-form-urlencoded

grant_type=urn:ietf:params:oauth:grant-type:token-exchange&subject_token=<原用户AccessToken>&subject_token_type=urn:ietf:params:oauth:token-type:access_token&audience=meeting-service-api&scope=meetings.create
```

仅接受表单 grant_type、subject_token、subject_token_type、可选 requested_token_type、audience、scope 和可选 client_id。Token 类型仅接受 Access Token；requested_token_type 省略时同样签发 Access Token。audience 单值必填，scope 是非空空格分隔集合，client_id 若提供须与 Basic 一致。限制请求大小，拒绝重复/查询/未知参数、actor_token、resource 和身份注入；复用 Fosite 认证设施，不自行实现 Secret 校验。

来源必须是本 Provider 给此来源客户端签发的有效用户 Access Token，拒绝 ID、Logout、Refresh、机器、外部、原生 Token、Cookie 及交换 JWT。签发同时满足：

1. 来源凭据、CheckSourceGrant、来源绑定、用户、根登录及当前客户端有效。
2. 来源与目标实例、activation/resource/sender 版本、目标 credential_generation 均与批准和快照匹配，来源仍登记、资源仍启用，用户及根登录仍有效。
3. DPoP 证明有效，其 jkt 是此来源当前凭据版本下的活动同步密钥。
4. requested scopes 同时属于历史目标快照和当前资源的允许集合。

目标业务 scopes 不必是原 OIDC GrantedScopes 的子集，权限来源是独立管理员批准。不得为此放宽旧 grant、GetScopes、Storage.get 或 ReconcileApprovals。

```json
{
  "access_token": "<委托JWT>",
  "issued_token_type": "urn:ietf:params:oauth:token-type:access_token",
  "token_type": "DPoP",
  "expires_in": 300,
  "scope": "meetings.create"
}
```

调用方按目标 Client ID 加 `-api` 计算交换请求的 audience，目标 API 同样据自己的 Client ID 计算期望 aud。发现扩展 `target_audience_suffix` 返回该固定后缀。自动映射只简化管理配置，不删除 JWT 的 aud 或放宽单目标匹配。升级后旧自定义 Audience 的快照和 Token 失效，来源须建立新授权后申请派生 Audience；不将旧别名自动映射到新目标，也不修改历史撤销记录。

不返回新 ID Token 或 Refresh Token。实际 exp 取签发后 300 秒、来源 Access Token 协议截止、来源绑定截止、父登录截止的最早值，expires_in 返回实际剩余寿命。响应使用 no-store，凭据只保存在来源后端。

### JWT 与签名用途

Header 固定 RS256、typ=at+jwt 及委托用途 kid。必需声明为 iss、精确单目标 aud、用户 sub、来源 client_id、目标授权 sid、本次 scope、iat、exp、随机 jti，以及包含已验证公钥指纹的 cnf.jkt。验证声明类型、有效时间与可选 nbf，拒绝重复关键字段及未知 crit；时钟容差不延长已知撤销或租约。

使用独立委托用途签名密钥，复用成熟签名库、密钥保管和轮换设施。原 JWKS 不包含委托公钥；/oidc/jwks?purpose=delegation 只发布委托公钥，未知、重复或额外查询参数返回 400，代理缓存须区分完整查询。两种公钥集合在功能关闭后仍可只读获取，响应沿用 no-store。

ID/Logout 验证只信原集合，委托 JWT 只信委托集合；kid 全局唯一但前缀不是用途证明。固定 issuer、算法、类型及可信发现中的同源 JWKS 地址，不读取 Token 自带 jku/x5u，限制密钥数量、响应体和未知 kid 刷新频率。原 ID Token 验证拒绝 at+jwt。

原轮换管理路径可增加 purpose=delegation，省略仍只轮换原 OIDC 密钥。委托轮换请求同时携带 expected_version 与 expected_delegation_version；在委托配置排他锁内检查后者，不匹配返回 409 并要求重新确认。委托轮换每次替换完整签名集合，仅保留新密钥及其公钥，并推进 activation_generation；旧来源委托授权和令牌失效，需重新建立来源授权才能继续交换。传入 compromised_kid 时先校验其存在，再执行同样的全量替换；不为核验历史撤销请求保留或重新信任旧公钥。目标必须在线检查，不能仅凭尚未刷新的 JWKS 缓存继续续租；此前已发放的在线检查租约最多五秒。普通 OIDC 签名密钥和来源 DPoP 密钥不受此轮换影响。

## 自动发现 DPoP 公钥与防重放

### 公钥如何成为可信服务身份

来源生成并保管 ES256 / EC P-256 私钥，并在已登记 OIDC 回调地址的同一 HTTPS 来源发布固定端点 `/.well-known/magicchat-delegation-jwks.json`。例如回调为 `https://service.example/studio/auth/callback`，公钥端点就是 `https://service.example/.well-known/magicchat-delegation-jwks.json`。不同委托来源不得共享此端点（即回调不能仅以同一 HTTPS origin 下的路径区分来源）；来源登记检查全部端点冲突；客户端编辑只拒绝该次修改新引入的端点冲突，已有迁移冲突不阻塞无关 OIDC 客户端的新增、编辑或来源显示名修改。共享端点的存量配置停止同步，需调整来源后重新保存。清单是标准 JWKS：`{"keys":[<公开 P-256 JWK>]}`，最多 16 把签名公钥，不包含私钥；alg 若提供须为 ES256，use 若提供须为 sig；key_ops 可省略，提供时只能是 `["verify"]`。签名、加解密等其他操作、重复操作和私钥字段被拒绝，此兼容不改变 DPoP 请求内嵌公钥的严格校验。此端点必须发布来源实际用于 DPoP 的公钥，而非身份提供方的 Token 签名公钥。

管理页面仅选择来源客户端，不展示公钥同步详情，也不填写指纹或额外 JWKS URL；诊断状态由管理 API 的只读 jwks_status 提供。多个回调可以有不同路径，但必须具有同一个 HTTPS origin（主机和端口）。HTTP 或多个不同来源不能自动建立委托密钥信任，应为不同部署分别登记客户端。来源需自行提供上述公开端点，MagicChat 不修改外部服务。

独立后台任务每五秒检查刷新资格，并在请求完成后重新调度；每个来源两次尝试至少间隔 30 秒，最多四个并发。尚未过期的快照按到期时间优先；其余端点优先安排未尝试的来源，再按最久未尝试顺序重试，冷却到期不会丢失排队顺序。慢端点不会阻塞整批刷新。抓取验证普通 HTTPS 证书，不接受跳转，不发送账号凭据或 Cookie；DNS 解析后直接连接已校验地址，拒绝回环、链路本地、元数据和多播地址。已登记的内网服务可使用私网 IP，证书仍须受信且匹配。单次请求最多三秒，响应不超过 32 KiB；抓取不占用授权事务。清单无效或请求失败不更新快照，最后成功结果最多有效 120 秒，超过后交换、撤销及目标续租均拒绝使用该来源密钥。目标五秒租约同时受 JWKS 快照截止约束。

指纹由服务端按 RFC 7638 对 crv、kty、x、y 计算 SHA-256，以无填充 Base64URL 表示。密钥注册表仍是归属和退休历史的权威：每个 jkt 永久固定到一个客户端实例，retired 不可恢复。有效新清单新增密钥并退休清单中已移除的密钥；空清单撤下全部密钥。重新发布退休密钥、其他来源的密钥或旧凭据版本的密钥不会恢复资格。来源的回调 origin、实例、Secret 版本、配置或已提交同步快照发生变化后，在途抓取结果不得恢复旧状态。回调 origin 按主机及数值规范化后的端口比较（00443 与 443 等价）；origin 修改在同一事务中删除公钥快照并推进委托版本，随后改回旧 origin 仍必须重新抓取，旧快照及编辑前的在途请求不能恢复信任。仅路径变化且 origin 不变时保留快照。

业务请求自带的 jwk 只用于核验签名，不能登记密钥或改变公钥端点。签发 JWT 将 client_id、用户、audience、scopes 和 cnf.jkt 共同签名；目标验证调用方持有对应私钥。管理员仍决定哪些来源可发起委托和各目标允许的业务范围；公钥同步不扩大目标权限。

正常轮换先在 JWKS 同时发布新旧公钥，等待同步后切换请求与 Token 缓存，旧 Token 耗尽后移除旧公钥。Token 必须用其绑定的私钥发请求，新私钥不能搭配旧 Token。Secret 重置或停用仍退休旧凭据版本的密钥，来源需发布新钥；同名新实例不能复用旧指纹。仅泄露 Token 或仅泄露 Secret 加用户 Token，不能替代受信端点中的来源私钥；若该端点控制权也丢失，则按来源被攻陷处理。

升级时旧指纹和定向策略不再作为管理输入或信任依据，数据库归属、退休、撤销与审计历史保留。数据库 `access_model` 未确认为 `registered_clients` 的存量配置先暂停，管理 API 返回 `approval_required=true`；此时不建立委托快照、不交换令牌，也不启动公钥同步。管理员须核对新模式允许已登记来源访问全部启用目标且取消旧用户名单限制，在委托保存请求中明确提交 `confirm_access_model=true` 才能确认模型；普通保存、轮换密钥、重新登录和后台同步均不能代替确认。确认后推进激活版本，首次同步前来源委托仍不可用。旧模式的来源快照和 Token 不能复用，来源需建立新的标准 OIDC 授权。扩大的目标范围不自动补进已有用户授权。发现响应通过 `approval_mode=registered_clients`、`dpop_key_source=callback_origin_jwks` 和 `sender_jwks_path` 声明接入方式。

### 证明校验

DPoP Header 恰好一个、最多 8 KiB；typ=dpop+jwt、alg=ES256、公钥为有效 P-256。拒绝私钥、对称算法、none、未知 crit、重复 JSON 关键字段、重复或逗号拼接请求头及远程密钥引用。

| 字段 | 校验 |
| --- | --- |
| jti | 每次 HTTP 尝试新生成，至少 128 位随机性，22–128 位可打印 ASCII |
| htm | 匹配本次 HTTP 方法 |
| htu | 匹配可信外部 URL，按标准去除 query 和 fragment |
| iat | NumericDate，初始接受过去 60 秒至未来 5 秒 |
| nonce | 交换与委托撤销使用各自端点/用途的主站 nonce |
| ath | 资源请求必须是本次 Access Token ASCII 值的 SHA-256 / Base64URL 摘要 |

资源请求使用 Authorization: DPoP <委托JWT> 及新的 DPoP 证明，要求证明 jkt=cnf.jkt，验证 ath、方法、URL、时间及重放后才执行业务。交换的 subject_token 和撤销表单 token 不按资源 Authorization Token 强加 ath 语义。

主站 nonce 缺失、过期或不匹配时，在客户端认证及基础证明验证后返回 400 use_dpop_nonce 和单个 DPoP-Nonce 头，不签发或撤销任何状态。nonce 由独立用途密钥认证，包含随机量、issuer、端点/用途、来源实例、jkt 和截止，初始有效 60 秒，多副本共享验证材料；nonce 的未来签发上界允许最多 10 秒副本间时差（各节点 UTC 误差不超过 5 秒），其 exp 仍按严格截止检查，不延长证明 iat 窗口或授权租约；可配合不同 proof jti 多次使用，不能延长 iat 窗口。

客户端按 `(issuer, client_id, jkt, endpoint, purpose)` 隔离 nonce，凭据重建时清除旧缓存。挑战重试直接使用本次响应 nonce 和新 proof jti，最多自动重试一次且服从请求预算，避免并发响应覆盖。目标首版不要求资源侧 nonce，仍严格执行 iat 和重放校验。

htu 使用部署配置的 HTTPS origin 和可信路由上下文；代理剥离外部伪造的 Forwarded/X-Forwarded-*，禁止绕过入口。统一按 RFC 3986 规范化，不双重解码或合并不同转义路径，不自动跨 origin 转发凭据。DPoP 不签正文或 query，仍依赖 TLS、可信代理、参数校验及 ACL，不能防止截获完整请求后的首次抢先使用。

### 固定 PostgreSQL 防重放

主站及每个逻辑目标资源各使用 PostgreSQL 唯一约束，键为 `(verifier/purpose, jkt, proof_jti)`，不能按副本或自报 Host 隔离。主站区分 token 与 revoke。签名、时间和绑定验证通过后，在业务事务之前以独立短事务唯一插入，成功提交并释放连接后才能签发、撤销或执行副作用。业务失败不删除证明记录，结果未知不执行后续副作用；重试必须使用新证明。

记录至少保留 90 秒，覆盖接受窗口、容差和清理误差；内存只可加速，不能替代共享唯一性。命中五秒授权租约的每个资源请求仍须验 DPoP 并写一次共享重放记录。这是请求成本，不因精简而省略。验签、失败挑战和重放均须限流，非法任意公钥不能创建注册记录。

生产部署须固定并验证持久化、单写入方及允许的切换约束；启用高可用时，使用满足已确认重放记录不丢失的同步复制和选主配置，单主部署不自动切换。本地 COMMIT 或异步副本可用不足以证明切换安全。首版不实现动态存储适配和自动恢复编排，但检测到存储失败、写结果未知或未经确认的主库变化时必须拒绝相关请求并保持故障锁定，不能连接恢复就自动放行。无法证明历史完整时，通过固定部署的停收/readiness 手段停用该 verifier 的全部调用，人工隔离旧写入方并确认所有验证副本停收，不能仅重启一个节点。

恢复前确认存储就绪和可靠时间，从全副本停收且旧方被隔离时起等待至少 90 秒，再统一人工恢复。该窗口按 iat 60 秒、未来容差 5 秒、节点 UTC 误差各不超过 5 秒及余量计算；条件未知、节点未停收、再次切换或时间异常时保持关闭并重新计时。停收状态不能只存在可能丢失记录的数据库内，重启不能默认恢复。没有可靠隔离能力的部署保持不可上线。

若授权、资源配置或密钥登记发生历史回退，等待重放窗口不够：模块保持关闭，人工核验数据、生成不复用的 activation_generation、失效旧绑定并要求新授权。恢复规则作为运维流程和故障演练内容，不建设自动故障控制平台。

## 委托检查与目标鉴权

### 检查契约

目标以原 client_credentials Token 调用既有检查路径，保留 magicchat-integrations audience；sessions/check 要求 identity.sessions.check，memberships/check 要求 directory.memberships.check。机器认证返回当前目标实例，只能检查发给自己的 jti。

```json
{
  "sessions": [
    {"subject": "<用户UUID>", "sid": "<目标授权sid>", "token_id": "<JWT jti>"}
  ]
}
```

每批 1–100 项，限制体积并严格解码。批内只允许一种模式，混合省略/携带 token_id 或 token_id 为 null、空值、错误类型均返回 400。没有 token_id 时保留旧检查行为，不能以委托 sid 取得普通父登录资格。

```json
{
  "sessions": [
    {
      "subject": "<用户UUID>",
      "sid": "<目标授权sid>",
      "token_id": "<JWT jti>",
      "active": true,
      "delegation_active": true,
      "client_id": "document-service",
      "scope": "meetings.create",
      "dpop_jkt": "<公钥指纹>",
      "token_expires_at": "2026-12-17T12:05:00Z",
      "valid_until": "2026-12-17T12:00:05Z"
    }
  ],
  "valid_until": "2026-12-17T12:00:05Z"
}
```

有效结果须联合核对 jti、来源绑定、CheckSourceGrant、目标快照及其撤销状态、各实例与安全版本、当前来源登记及目标资源、活动 jkt、用户/根登录和全部截止。未知、跨目标、已撤销或字段不匹配统一无效，不披露其他来源信息；存储失败返回服务错误。

目标按 subject、sid、token_id 匹配逐项响应，要求 active=true、delegation_active=true；将权威 client_id、audience、规范化 scope、exp、dpop_jkt 与 JWT 及本次证明逐一比较。缺字段或冲突拒绝，不能退回普通父登录、其他用户登录态或仅凭本地验签放行。

memberships/check 的每条 checks 在 subject、sid、group_id 外增加 token_id，先检查委托，再核对目标在快照和当前登记中均具备相应群成员核验资格，最后读取当前群成员事实。响应回显 token_id，只有委托和成员关系均有效时 member=true，逐项租约同样受限。该事实不授予资源权限，也不能消除仍有效的个人 ACL；不扩展关系、通知或通讯录等其他接口。

目标按 `(iss, sub)` 匹配账号，没有账号时依受限开户策略处理或拒绝，不能按邮箱合并或默认授予管理员。实际调用顺序为 JWT 用途/签名/必需声明验证、DPoP 及重放验证、有效委托租约、scope 与目标 ACL。OIDC 登录兼容不等于业务 API 已支持这些要求；无法通过现有插件、中间件或配置适配的第三方保持关闭。

### 五秒租约与业务操作

租约上限为服务端检查请求开始后五秒、JWT、来源绑定、CheckSourceGrant 有效截止和父登录截止的最早值。检查批次从主库取得同一一致性视图，计时不晚于第一次授权读取；目标再以本地发起检查前的单调时刻限制最多五秒，包含排队，不因网络延迟或时钟容差延长。

目标首版只需进程内按 issuer、目标实例、subject、sid、jti 缓存租约，并合并同键并发检查；无租约或过期时同步检查。无需预先实现后台续查、跨键微批调度、共享正向缓存或通用熔断框架。协议保留批量能力，后续仅按实测需要优化调用方式。

明确无效立即清除并阻止迟到旧响应恢复；服务错误可用完原租约，不能续期或加宽限。进程重启丢弃正向结果。租约仅缓存授权状态，每个请求仍验证新 DPoP。机器 Token 过期时协调更新一次并在预算内重试，不能把它当作用户退出；租约耗尽且检查不可用返回可重试 503。

撤销提交后，最长原五秒租约内停止新操作准入。每次普通 HTTP 操作在完成认证和资源 ACL 后、首次业务数据访问或副作用前核对有效租约和 JWT；前置排队不延长租约。目标定义路由自身的有限执行超时、幂等与结果确认方式，不统一规定所有 API 必须五秒执行完毕。准入时固定执行截止为路由预算、原请求截止及 JWT 截止的最早值，准入后不能靠续查重置预算，也不能据此建立长连接或长期任务。

已准入操作不保证随撤销立刻回滚；执行超时或明确失效时停止启动后续工作，尽力取消未提交步骤。COMMIT 或外部请求发出后，超时/断连不证明失败，按原业务幂等键核验，不盲目重复副作用。业务要求更强的提交撤销保证或存在不可控外部副作用时须单独评估，身份模块不提供跨服务事务协议。长连接、流式响应和异步任务保持其已验收的原生业务认证，不将委托 JWT 转成 Cookie、URL Token 或长期凭据。

## 撤销接口

| 层级 | 权威状态与影响 |
| --- | --- |
| 单 jti | tokens 行 revoked，只停止此 JWT，来源仍可按有效批准申请 |
| 单来源授权到单目标 | targets 行 revoked，此用户授权到该目标全部 JWT 失效，不影响其他目标或来源刷新 |
| 原来源授权族 | 原 OIDC 状态，通过 CheckSourceGrant 失效全部关联委托 |
| 根登录及客户端 | 原身份状态和实例/版本检查，最长原租约后阻止新准入 |

/oidc/revoke 原不透明 Token 保留原行为。委托撤销要求当前来源 Basic 认证、当前任一活动同步密钥签名的 DPoP、revoke 用途 nonce 和委托用途验签；只能清理同一来源实例的历史记录，不要求仍持有被撤销 Token 原绑定私钥。

```http
POST /oidc/revoke
Authorization: Basic <来源客户端凭据>
DPoP: <当前活动同步密钥的本次证明>
Content-Type: application/x-www-form-urlencoded

token=<目标委托JWT>&token_type_hint=access_token&delegation_audience=meeting-service-api
```

只提交委托 JWT 时撤销单 jti，返回 200 与 {"revocation_scope":"delegation_token"}；携带非空单值 delegation_audience 且与 JWT 和历史记录一致时，仅撤销其目标行，返回 {"revocation_scope":"delegation_target"}。拒绝重复、未知参数和身份注入，允许可选 client_id 与 Basic 一致；禁止原用户/机器/Refresh Token 进入定向扩展。已判为委托用途的请求失败不能回退旧 handler，缺确认字段视为版本不匹配，不自动尝试整体撤销。

当前来源身份、证明和历史用途签名验证通过后，未知或已撤销记录按相同模式确认，归属不符不得修改状态。认证失败返回 401，服务故障不返回清理成功。允许 exp 已过但历史签名仍可核验的 JWT；核对其声明与持久化记录，不恢复访问资格。

交换和撤销使用不同最终条件：

| 校验 | 交换 | 委托撤销 |
| --- | --- | --- |
| 当前来源实例、Secret、活动证明密钥、nonce、时间及重放 | 全部必须有效 | 全部必须有效 |
| 原用户 Token、CheckSourceGrant、用户与根登录 | 必须有效 | 不要求，撤销请求无需用户 Token |
| 委托开关、来源、目标及安全版本 | 当前批准与快照必须有效 | 可关闭、删除或失效，验证历史归属即可 |
| 原被撤销 JWT 到期、旧 jkt 退休 | 不作为交换来源 | 可清理，不要求旧绑定私钥仍活动 |

同一来源 Secret 重置后可使用新凭据及新同步密钥清理旧记录；来源删除后同名新实例无此权力。最小历史核验记录按清理期限保留；委托签名密钥轮换后不再保留旧公钥，旧密钥签发的 JWT 无法继续用于历史撤销，相关授权已由激活版本失效。没有历史目标凭据且目标仍有效时可先申请再撤销；目标已失效时无需为清理恢复权限。

## 持久化与事务

### 最小持久化状态

| 表 | 核心内容 |
| --- | --- |
| service_delegation_settings | 配置、管理版本、安全版本、来源/目标实例引用与 JWKS 有效快照 |
| service_delegation_sender_keys | 全局唯一 jkt、owner 实例、登记时 credential_generation、active/retired 和审计时间 |
| service_delegation_origins | 来源实例 + grant ID 唯一，原 Client ID、用户、根登录、source generation、activation_generation、绝对截止；不保存来源撤销镜像 |
| service_delegation_targets | 来源绑定 + 目标实例唯一，audience、随机 sid、权限快照、批准来源、安全版本、目标 credential_generation、active/revoked |
| service_delegation_tokens | 唯一 jti、目标授权引用、签发 scopes、jkt、iat/exp、active/revoked；关联取得其余权威声明 |
| service_delegation_proof_replays | verifier/purpose + jkt + proof jti 唯一、登记和清理截止；独立短事务提交 |

目标快照只保存在目标表，不维护同义 JSON 副本。sid 在 targets 唯一索引中保存，不新增 session 表。索引覆盖来源 grant、根登录、目标依赖、jti 和清理截止；原 oidc_records 按 `(client_id, request_id, kind, active)` 批量读取权威状态，查询计划验证成本，避免每个 jti 扫描历史墓碑。

绑定、目标撤销及最小 Token 核验记录至少保留到来源绝对截止和所有关联凭据失效之后，不能按 JWT 五分钟寿命提前删除目标撤销记录。jkt 归属历史和安全版本不因清理复用；普通 OIDC 清理逻辑保留。不额外持久化完整委托 JWT、来源明文 Token 或 Secret，签名材料沿用既有凭据保护。

### 写入顺序与一致性

交换和委托撤销复用同一两阶段编排，避免业务长事务里再申请独立重放连接：

1. 限流、严格解析，用短期只读视图复用 Fosite 客户端认证，按相应操作验证凭据归属、DPoP 和 nonce；释放读取连接后独立提交证明唯一插入，再释放连接。
2. 开始授权写事务，重新读取配置和状态，按上述交换/撤销矩阵核对当前认证实例、generation、credential_generation、活动密钥、证明时间和业务条件；提交后才返回结果。预检不代表最终批准，失败也不退还已消费 proof jti。

预检结果仅使用内部不可变结构，绑定操作、方法、外部 URL、参数摘要、凭据引用、认证版本、jkt 和 proof 时间窗，不能接受调用方“已验证”标记或客户端可重用票据。证明排队过期、密钥退休或认证事实变化时拒绝；结果不确定的重试是新 HTTP 尝试和新证明。

统一相对锁序为原 OIDC 配置共享锁 → 来源客户端锁 → 委托配置锁 → 来源绑定/目标行 → Token 行，不为 A → B 额外锁 B 的协议客户端行。独立配置保存取得原配置共享锁及委托配置排他锁；原客户端管理取得原配置排他锁后处理实例、凭据版本和密钥退休，不反向等待协议锁。检查只做主库一致性读取，不经过来源客户端排他锁。所有等待有预算，真实 PostgreSQL 验证双向交换、管理修改及撤销并发。

正常来源刷新仍严格轮换，多副本按本地授权记录协调，响应丢失不能盲目重放旧 Refresh Token。交换缓存按来源授权、audience、规范化 scopes、jkt 隔离，可合并同键请求；来源 Token 余额不足时先刷新，不能假设委托一定有五分钟寿命。

### 错误与容量

| 场景 | 返回与处理 |
| --- | --- |
| 客户端认证失败 | 401 invalid_client |
| 未批准交换、来源无效、目标无效或 scope 越界 | 400 unauthorized_client / invalid_grant / invalid_target / invalid_scope；不披露内部归属 |
| 格式或证明错误 | 400 invalid_request / invalid_dpop_proof；nonce 挑战用 use_dpop_nonce |
| 资源 JWT / DPoP 无效 | 401 invalid_token / invalid_dpop_proof，使用 DPoP WWW-Authenticate |
| 资源缺 scope 或 ACL 拒绝 | 403，不自动提权或用户重登录 |
| 主站存储失败 | 500 server_error，退避，不永久退出用户 |
| 目标在线检查失败 | 可用完原租约，耗尽后 503；不续租或新增宽限 |
| 目标重放存储失败或唯一性不确定 | 本次请求立即 503，即使命中有效租约也不执行副作用 |
| 配额耗尽 | 429 与 Retry-After |

invalid_target 只停止当前目标，invalid_scope 作为业务配置问题处理；仅来源凭据真正到期时刷新，未建绑定可尝试一次标准授权。证明失败不能降级 Bearer。服务错误、nonce 挑战和失败证明仍计入入口及认证成本。

首版先复用部署现有限流设施，配置来源客户端、来源授权/目标的交换速率及有效 Token 数上限，认证前限制无效请求成本；具体值由压测确定，不把未经验证的配额写成容量结论。预留原登录/刷新、撤销及检查连接预算，有界排队，超载拒绝，不关闭防重放或延长租约。

按实际请求速率测试最多 100 用户、两个目标，记录 DPoP 验签和客户端认证成本、每请求重放写入、活跃 jti 检查量、90 秒记录量与清理滞后、连接峰值、p95/p99 和原登录/刷新延迟。单机多进程只证明部分一致性，不证明跨主机故障切换能力。

## 实施、验收与回滚

### 实施范围

| 位置 | 职责 |
| --- | --- |
| 新 application/servicedelegation | 来源/目标配置、快照、签发、委托检查和定向撤销 |
| OIDC 认证/存储适配器 | 原客户端/用户/机器 Token 认证、批量 CheckSourceGrant，不增加原 scope 白名单逻辑 |
| 原 authorize | 事务内来源绑定钩子及局部失败隔离 |
| 客户端管理及迁移 | 只读实例标识、credential_generation、密钥退休和重新批准 |
| 原 HTTP OIDC/integration 路由 | 旧包装器前分派、两阶段处理、严格检查模式 |
| 原签名及 JWKS 设施 | 委托用途密钥隔离及轮换 |
| 管理页面和原管理接口 | 双版本校验、实例失配展示、显式重新批准 |
| 接入方适配与运维 | DPoP、租约、目标 ACL、固定 PostgreSQL 及人工故障恢复 |

首版不改 Refresh Token handler、普通 SID/父登录登记、GetScopes 或 ReconcileApprovals 来承载业务权限，也不增加原撤销路径的委托写钩子。独立服务的实现文档留在各自项目，本文只约定提供方契约。

### 能力发现

在现有发现响应增加 Token Exchange grant URN、签名算法及以下私有扩展，目标业务 scopes 仍不进入原 scopes_supported：

```json
{
  "access_token_signing_alg_values_supported": ["RS256"],
  "dpop_signing_alg_values_supported": ["ES256"],
  "magicchat_delegation": {
    "version": 1,
    "approval_mode": "registered_clients",
    "target_audience_suffix": "-api",
    "dpop_key_registration_required": false,
    "dpop_key_source": "callback_origin_jwks",
    "sender_jwks_path": "/.well-known/magicchat-delegation-jwks.json",
    "sender_jwks_refresh_seconds": 30,
    "sender_jwks_max_age_seconds": 120,
    "token_endpoint_nonce_required": true,
    "revocation_endpoint_nonce_required": true,
    "jwks_uri": "https://chat.example/oidc/jwks?purpose=delegation",
    "sessions_check_token_id_supported": true,
    "memberships_check_token_id_supported": true,
    "max_check_batch_size": 100,
    "max_lease_seconds": 5,
    "revocation_guarantee": "new_operation_admission",
    "resource_request_profile": "bounded_http",
    "long_lived_connections_supported": false,
    "target_revocation_parameter": "delegation_audience",
    "target_revocation_response_field": "revocation_scope"
  }
}
```

这是扩展片段，不是完整响应。接入方固定 issuer，能力缺失或契约版本不支持时不开放调用边；发现只表明提供方能力，不能替代真实目标 API 联调。

### 必须验收的场景

| 范围 | 必须证明 |
| --- | --- |
| 旧 OIDC 兼容 | 授权码 + PKCE、刷新、机器 Token、UserInfo、目录/通知/关系、原退出及管理并发保持原语义 |
| 快照建立 | 旧授权、空绑定和钩子失败不自动补权；扩大目标范围须新授权，缩小或删除重建不复活旧快照 |
| PostgreSQL 故障 | 局部钩子回滚后原事务健康才允许普通登录继续，连接断开或事务失败无部分授权/Token |
| 来源生命周期 | 正常刷新不误撤销；显式/重放撤销、退出与停用经原状态阻止续租，无需委托镜像 |
| 实例及管理 | 同名新登记不继承旧批准；普通保存拒绝自动换绑，显式重新批准原子完成且新配置关闭 |
| 跨服务授权 | 错来源、方向、用户、audience、scope 均拒绝；目标 ACL 拒绝和群事实不形成提权 |
| JWT 和 JWKS | 用途、算法、类型隔离；声明与同 jti 权威记录不一致拒绝，未知 kid 刷新有界 |
| DPoP 信任 | 未登记/错误/退休密钥、缺证明、错误 ath/htu/htm/nonce 和重复头均拒绝，不自动登记或降级 |
| 并发重放 | 跨副本同证明仅首次登记，业务回滚不恢复证明；存储故障不执行新副作用 |
| 两阶段与锁序 | 预检后状态变化按操作矩阵复核，不嵌套占重放连接；双向交换及管理修改无无限等待 |
| 五秒租约 | 排队和响应延迟不延长，明确无效不被旧响应覆盖，重启不恢复正向缓存；检查持续失败后停止新准入 |
| 独立撤销 | 单 jti / 单目标不影响其他目标或来源刷新；授权过期、模块或目标关闭后仍可清理，同名新来源无权修改旧记录 |
| 目标操作 | 实际路由有有限超时，提交未知按幂等键核验，不因新证明重复写入；长连接/长期任务不借此获得持续授权 |
| 故障恢复 | 验证选定 PostgreSQL 拓扑的提交历史保证，以及不能证明历史完整时全副本人工停收和恢复流程 |
| 灾难恢复 | 授权状态回退不能只等 90 秒恢复，旧绑定失效并使用新的激活版本与来源授权 |
| 端到端容量 | 实际资源 API、DPoP、ACL、撤销和故障均联调，记录负载条件与原登录/刷新影响 |

验收使用明确提供的账号和资源，记录版本、实例、issuer/audience、结论和未测边界；不保存 Token、私钥或完整流量。审计记录用户、来源/目标及实例、授权引用、jti、配置版本、scopes、结果和请求 ID。仅提供方能签发 JWT 或单测通过不代表接入完成。

### 发布与回滚

1. 初始化客户端实例及独立表，部署兼容代码，委托默认关闭；固定 PostgreSQL 拓扑并明确人工恢复责任。
2. 完成原 OIDC 回归，确保全部服务副本支持一致分派和密钥用途隔离。
3. 在测试部署登记来源和目标资源，发布来源公钥并配置最小业务 scopes，建立新的标准 OIDC 来源授权，完成真实 API、ACL、撤销及故障验证。
4. 按实际容量逐条启用生产边和反向边，人工核对匹配实例与部署的验收结论。
5. 回滚先关闭委托或相关边，等原五秒租约耗尽后停止新准入，按业务自身超时排空在途请求并核验未知提交，再回退适配器。保留新表、安全版本和用途公钥。

完全旧版不能与启用委托的新版本混合服务；旧版本可能不认识用途隔离或配置扩展。恢复新模块时推进 activation_generation 并要求新绑定，不能恢复回滚前的历史委托。关闭委托不需要撤销普通登录或清理原 OIDC scopes。

## 协议参考

- [RFC 8693：OAuth 2.0 Token Exchange](https://www.rfc-editor.org/rfc/rfc8693)
- [RFC 9068：JWT Access Token Profile](https://www.rfc-editor.org/rfc/rfc9068)
- [RFC 7009：Token Revocation](https://www.rfc-editor.org/rfc/rfc7009)
- [RFC 9449：DPoP](https://www.rfc-editor.org/rfc/rfc9449)
- [RFC 7638：JWK Thumbprint](https://www.rfc-editor.org/rfc/rfc7638)

采用受限 Token Exchange 和 JWT Access Token；检查响应与定向撤销参数为本系统声明的扩展，不声明支持任意外部 Token、actor 链或全部标准可选能力。
