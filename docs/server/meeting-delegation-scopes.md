# 会议业务委托 Scope

提供方为会议业务定义 `magicmeet.*` 精确权限目录，接入客户端的服务类型选择 `meeting`，Client ID 可自定义，audience 自动按该 ID 加 `-api` 生成（例如 `conference-prod-api`），适用于已完成 DPoP、在线授权与资源 ACL 适配的普通 HTTP 控制操作。目录从现有会议列表、创建、设置、邀请、参会者、开麦提示、分享链接和偏好操作提炼，共 15 项；这是提供方已实现的签发与检查契约，不表示目标路由已经接受委托 JWT。

管理员在 OIDC 管理页面登记来源，并逐项选择目标允许范围；已登记来源无需逐方向、逐用户配置即可申请目标范围内的权限。目录通过 `delegation.scope_catalog` 返回，页面分别展示文档和会议选项；无自动批准或默认启用。手工配置沿用同一套后端校验。

## 完整目录与操作映射

以下路径描述现有业务操作，均相对于 `/api/v1`。接入目标必须在执行前固定 scope 与路由、请求字段的对应关系，同时保留现有用户、角色、关系和设备权限检查。

| Scope | 操作 | 权限边界 |
| --- | --- | --- |
| `magicmeet.meetings.read` | `GET /meetings`、`GET /meetings/active`、`GET /meetings/{id}` | 只读取当前用户可见的会议列表及详情快照；不产生媒体凭据，不订阅事件长连接 |
| `magicmeet.meetings.create` | `POST /meetings` | 创建普通会议或呼叫；初始邀请、明确目标或私聊呼叫的隐含被叫邀请还需邀请创建权限 |
| `magicmeet.meetings.write` | `PATCH /meetings/{id}` | 修改现有支持的会议设置与锁定状态；不隐含结束、邀请或参与者管理 |
| `magicmeet.meetings.end` | `POST /meetings/{id}/end` | 结束会议或取消/结束呼叫；目标继续检查主持人、协同主持人或原操作允许的呼叫参与者资格 |
| `magicmeet.meetings.leave` | `POST /meetings/{id}/leave` | 退出当前用户、认证身份和设备已经绑定的连接；不得按请求自报设备解除其他用户或其他设备连接 |
| `magicmeet.invitations.create` | `POST /meetings/{id}/invite`，以及创建中的初始邀请 | 邀请指定用户或群并登记相应可见范围；继续检查邀请者资格、聊天关系、成员资格和接收方接听策略 |
| `magicmeet.invitations.respond` | `POST /invitations/{id}/accept`、`reject` | 只接受或拒绝当前用户收到的邀请；不表示用户已经入会，不生成媒体 Token |
| `magicmeet.participants.write` | `PATCH /meetings/{id}/participants/{id}` 的 `hand_raised` | 只修改本人举手状态；不能修改他人的举手状态或代替参会者管理 |
| `magicmeet.participants.manage` | 同一路径的 `role`、`removed`、`microphone_blocked`、`audio_blocked` | 管理角色、移出和音频限制，保留主持资格、角色合法性、禁止移转主持人及禁止恢复已移除参会者等现有约束；不自动开启麦克风 |
| `magicmeet.microphone.request` | `POST /meetings/{id}/participants/{id}/request-microphone` | 主持管理者请求指定当前连接设备开麦；只是提示，不能绕过参会者同意或设备权限 |
| `magicmeet.microphone.respond` | `POST /meetings/{id}/respond_microphone` | 本人对已验证设备连接的开麦提示作回应；核对请求 ID、截止和设备绑定，不兑换长期媒体权限 |
| `magicmeet.links.read` | `GET /meetings/{id}/share-link` | 按原管理权限读取分享配置及可用链接；链接包含独立分享凭据，不写日志或当作委托 JWT 的替代品 |
| `magicmeet.links.write` | `POST`、`PATCH`、`DELETE /meetings/{id}/share-link` | 启用、更新、轮换、关闭链接及其访客策略；目标继续检查管理员资格和版本，不隐含链接读取权限 |
| `magicmeet.preferences.read` | `GET /preferences` | 只读取本人的接听、免打扰及已验证绑定设备的响铃偏好 |
| `magicmeet.preferences.write` | `PATCH /preferences` | 只修改本人的接听、免打扰及已验证绑定设备的响铃偏好；不修改其他用户或任意自报设备 |

权限按完整名称、大小写严格匹配。不支持通配符、前缀匹配或隐式继承；写入不包含读取，会议创建不包含邀请或分享配置。未知 `magicmeet.*` 在自定义 audience 下同样拒绝；会议类型的客户端不接受文档或其他服务的 scope，与客户端名称和 ID 无关。原设计示例 `meetings.read/create` 不作为本目录的别名，已有自定义目标的批准不会自动迁移到新命名空间。

## 组合请求

| 请求意图 | 必须同时具备 |
| --- | --- |
| 创建空会议 | `magicmeet.meetings.create` |
| 创建带用户或群目标的会议、创建带初始邀请的会议或私聊呼叫 | `magicmeet.meetings.create` + `magicmeet.invitations.create` |
| 读取会议详情及分享链接 | `magicmeet.meetings.read` + `magicmeet.links.read` |
| 同一参与者更新同时含本人举手和管理字段 | `magicmeet.participants.write` + `magicmeet.participants.manage`，并分别检查本人/管理者资格 |
| 创建会议并开启分享链接 | 创建请求用 `magicmeet.meetings.create`，后续独立链接请求用 `magicmeet.links.write`；组合接口则检查二者并集 |
| 修改偏好后返回完整偏好数据 | `magicmeet.preferences.write` + `magicmeet.preferences.read`；只有写权限时仅确认变更结果 |

现有部分写接口返回完整会议快照或分享链接；目标接入时须检查附加读取 scope，或裁剪为本次变更确认结果。不能因复用现有响应模型而用写权限泄露完整读取数据。同理，邀请、角色和开麦字段须在副作用前核对其全部所需 scope，业务失败不能留下部分授权。

提供方签发只验证申请集合是否同时属于当前目标允许范围和来源授权建立时的快照。目标才知道实际路由及字段组合，必须据此检查权限并集。对于未完成路由检查、设备身份验证和响应裁剪的接口，部署保持相应批准关闭。

## 媒体、会话与后台边界

普通委托不覆盖 `join`、`takeover`、`/rtc`、事件 WebSocket、访客 join-context、浏览器/native 登录退出或原生媒体连接。它们会建立持续连接、返回媒体 Token 或依赖浏览器/本机凭据，继续使用原有独立业务身份；没有 `magicmeet.meetings.join`、`magicmeet.media.connect` 等可批准权限。

离会、邀请回应、开麦回应与设备偏好等有限 HTTP 操作也依赖既有用户/设备事实。目标须从已认证的内部绑定解析这些事实，不能把委托 sid 转成普通登录、把 JWT 转成 Cookie、信任业务请求的 `auth_session_id/device_id`，或在接受邀请后自动调用媒体入会。

录制、转写、会议纪要、会议删除/恢复等没有现成业务实现，目录不预先为其签发权限。后续实现后另行定义名称与业务约束，不能扩大现有 scope 含义。目录也不授予主站目录枚举、消息通知、管理员身份、跨用户会话或长期后台任务资格。

## 提供方验证与接入状态

自动测试覆盖 15 项逐项签发、组合签发、JWT 的 audience/sub/client_id/cnf.jkt 和精确 scope 绑定、五秒在线租约及跨目标隔离；还覆盖大小写、未知、通配符、媒体权限和其他服务权限拒绝。会议权限不进入普通 OIDC 用户/机器 scope 或原登录发现清单。

这些检查已经在真实 PostgreSQL 上执行。真实会议路由的 DPoP、独立共享防重放、设备事实、字段组合与 ACL 校验仍需目标接入和实际 API 验收；目录与签发通过不等于业务端到端完成。模块默认关闭，批准范围扩大需新的标准来源授权。通用凭据和运维要求见 [委托协议](oidc-service-delegation.md) 与 [部署与验证](oidc-service-delegation-operations.md)。
