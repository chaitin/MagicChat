# 文档迁移命令

迁移覆盖旧 Tiptap/Yjs 富文本、Markdown、受支持的 Office/PDF 原文件、富文档内图片与附件，以及目录和项目权限。富文本先转 Markdown，再通过 MagicDoc `POST /admin/v1/documents` 创建在线富文本文档；原 Markdown 通过 `/admin/v1/markdown` 保持 Markdown 类型。普通项目各创建一个知识库，项目所有者为库主，关联有效群组获得知识库 editor 授权，并对库内迁移文档设置 admin（可管理）授权；个人文档进入所属用户的“我的文档”。

适用场景：MagicDoc 全新部署，旧 MagicChat 文档尚未绑定远端资源。发现远端绑定时表示来源不符合本次迁移前提，应核对数据；接管已存在的远端文档不属于本次交付范围。

## 数据与权限映射

| 来源                                 | 目标                                               |
| ------------------------------------ | -------------------------------------------------- |
| 有效普通项目                         | 一个知识库，项目名称作为库名                       |
| 项目所有者 `OwnerUserID`             | 知识库所有者，即当前项目模型中的管理员             |
| 项目关联的有效群组                   | 知识库 `group/editor`，文档 `group/admin`；无群项目仅所有者可访问 |
| 个人项目                             | 所属用户的“我的文档”，不额外创建项目目录或知识库   |
| 原目录树                             | 目标根目录下的对应目录树                           |
| 普通项目资源创建者 `CreatedByUserID` | 保留为创建者署名，不额外获得访问权                 |

子目录继承知识库权限；库内迁移文档保持 `inherit`，并为项目关联群组添加直接 `admin`（可管理）授权，使群成员可以编辑、删除和恢复文档。MagicDoc 的群组不能设置为知识库管理员，因此不能直接把知识库 `group/editor` 改成 `group/admin`。个人资源不设置群授权。个人项目存在有效群关联或创建者与所属用户不同会阻塞，不能擅自改变归属或访问范围。用户 UUID 必须对应同一 OIDC issuer 下的 sub，群 UUID 必须对应集成目录的群 ID。群成员变化由目标实时检查，不展开成固定个人授权；后续项目所有者、项目与群关联变更不会由一次性迁移自动同步。

迁移包由 `source.json`（正文快照、来源证据与文件引用）、`blobs/`（原始二进制文件）、`manifest.json`（资源清单、产物摘要、阻塞和转换警告）、`content/`（转换产物）及导入时生成的 `registry.json`（目标映射与回执）组成。历史修订、评论和原始时间不还原为目标原生记录，应随数据库及对象存储备份保留。迁移不要求旧聊天卡片、收藏或旧 UUID 链接继续可用。

新导出的包使用 `binary_storage: "files-v1"`：图片、附件及 Office/PDF 原文件按原始字节存放在 `blobs/<sha256>`，JSON 只保存相对路径、字节大小和摘要，不再包含这些文件的 Base64。相同字节在一个包内复用文件；上传仍按目标文档分配独立资源。Go 从对象存储流式落盘，Node 流式校验本地文件并使用文件支持的 Blob 发送 multipart，避免把整个附件读入内存。正文转换所需的 Yjs 快照仍随来源证据保存在 JSON。

来源 JSON 本身保留 256 MiB 编码上限，用于约束正文快照和元数据；独立文件不计入该额度。单附件最多 500 MiB，Office/PDF 原文件最多 256 MiB，并同时遵守目标上传限制。400 MiB 附件可使用独立文件方案迁移。路径必须位于来源或包目录内；缺失、大小或摘要不符、越界路径及指向目录外的符号链接会在目标写入前拒绝。文件按 0600、目录按 0700 保存；不要仅复制 JSON 而遗漏 `blobs/`。

旧版内嵌 Base64 包继续按原格式读取和续跑，不自动改写包、摘要或创建回执。Go import/finalize 根据已有包选择原有来源生成方式，避免新格式影响旧幂等请求；旧包的 JSON 仍受原编码上限约束。


## 构建

在仓库根目录执行：

```sh
pnpm --dir tools/document-migration install --frozen-lockfile
pnpm --dir tools/document-migration typecheck
pnpm --dir tools/document-migration test
pnpm --dir tools/document-migration build
cd server
go build -o /tmp/document-migrate ./cmd/document-migrate
```

需要 Node 22 以上、Go，以及服务端 POSTGRES\_\* 和对象存储环境配置。远端管理地址使用 HTTPS；私有 CA 通过 NODE_EXTRA_CA_CERTS 信任，禁止关闭 TLS 校验。HTTP 仅允许回环地址。

## 持久冻结与完成确认

先应用服务端数据库迁移 `00082_document_migration_fence.sql`。该迁移仅安装保护机制，不会自动冻结任何项目。首次冻结前仍需停止编辑器并完成刷盘。

```sh
/tmp/document-migrate freeze \
  --instance 10000000-0000-4000-8000-000000000001 \
  --package /path/to/migration/package \
  --converter /path/to/MagicChat/tools/document-migration/dist/migrate-cli.js \
  --maintenance-confirmed
```

可加 `--project UUID` 仅冻结一个项目。冻结状态写入数据库，在命令退出或进程崩溃后仍生效，数据库触发器拒绝正文、Yjs 状态、Office 内容与保存会话、远端绑定、项目归属和群关联变更。账号及群成员关系不冻结。冻结会阻止保存回调，所以必须先完成旧会话刷盘，不能用冻结代替刷盘。

导入和内容核验完成，并通过普通账号确认库主、群成员、非成员及退群用户权限后执行：

```sh
/tmp/document-migrate finalize \
  --instance 10000000-0000-4000-8000-000000000001 \
  --package /path/to/migration/package \
  --converter /path/to/MagicChat/tools/document-migration/dist/migrate-cli.js \
  --admin-url https://docs-admin.example.com \
  --maintenance-confirmed --target-maintenance-confirmed --permissions-confirmed
```

finalize 在源锁内重读来源，验证包处于 imported 状态、项目和文档管理授权回执完整、目标归属及正文仍正确，然后在同一数据库事务中把所有包内冻结项目标记 completed。完成结果在数据库提交后才输出。旧文档数据保持不可写，不删除原数据；完成后的项目业务名称、群关联等可继续维护，但这些变化不自动同步 MagicDoc 的独立知识库权限。此后可按维护计划开放目标服务。

尚未发布任何群权限且未完成的失败项目，可在目标副本仍隔离、旧保存任务已收敛的条件下执行 `abort`。参数与 freeze 相同，另需显式 `--project UUID` 和 `--target-maintenance-confirmed`。它只释放该项目的 frozen 状态，不删除或开放暂存副本。默认 import 先校验本地来源与已完成回执，再在任何远端调用前持久记录发布意图；记录意图后即使预检查或网络随后失败，也需恢复同一任务或人工核对，不能自动 abort。已经开始默认导入、处于 imported、留有群授权回执或 completed 的任务拒绝自动 abort，避免新旧双写。不要手动删除已完成的数据库保护记录；迁移回滚也会拒绝删除仍有保护记录的表。

## 导出、检查与导入

先停止旧编辑器及协同写入口，等待 Yjs 刷盘和 Office 保存完成。确认参数表示已执行外部维护措施，本身不会关闭编辑器或建立远端维护锁。来源实例 UUID 必须固定，输出目录必须不存在。

```sh
/tmp/document-migrate export \
  --instance 10000000-0000-4000-8000-000000000001 \
  --package /path/to/migration/package \
  --converter /path/to/MagicChat/tools/document-migration/dist/migrate-cli.js \
  --maintenance-confirmed

/tmp/document-migrate check \
  --package /path/to/migration/package \
  --converter /path/to/MagicChat/tools/document-migration/dist/migrate-cli.js

/tmp/document-migrate import \
  --instance 10000000-0000-4000-8000-000000000001 \
  --package /path/to/migration/package \
  --converter /path/to/MagicChat/tools/document-migration/dist/migrate-cli.js \
  --admin-url https://docs-admin.example.com \
  --maintenance-confirmed --target-maintenance-confirmed

/tmp/document-migrate verify \
  --package /path/to/migration/package \
  --converter /path/to/MagicChat/tools/document-migration/dist/migrate-cli.js \
  --admin-url https://docs-admin.example.com
```

export 可加 `--project UUID`，import 必须使用相同筛选。import 加 `--stage` 时仅暂存，不发布群授权；默认先导入并核验正文，再对知识库 PUT 完整群组 editor 授权，对普通项目的迁移文档 PUT 群组 admin 授权并保留继承，逐项核对响应、保存授权回执后返回 `imported`。这表示导入及授权写入完成，不等于真实用户鉴权和业务切换验收完成，仍返回 `permissions_verified=false` 和 `user_acceptance_required=true`。完成后重跑不重置已记录授权。旧版已导入的迁移包可在维护窗口内，用相同来源、包目录和目标重跑 import，补齐文档管理授权；无需重新导出或创建资源。文档权限 PUT 会全量替换直接授权，维护前需核对导入后是否有人工授权变更。缺少文档管理授权回执时 finalize 会拒绝完成，提示先重跑 import。

## 内容转换与限制

富文本转换保留可表示的标题、正文、粗斜体、删除线、链接、列表、任务项、引用、代码块及普通表格；合并单元格展开为网格，单元格文字仅保留一次，转换差异记录在 manifest 的 warnings 中。颜色、对齐、尺寸等排版不保留；原始快照保存在私有迁移包。未知节点及缺失资源字节明确阻塞。图片、附件不再通过 Base64 内嵌进入目标正文：迁移先创建空白在线文档，再分别调用 `POST /admin/v1/documents/{id}/images` 和 `/attachments` 上传，最后将返回的稳定链接替换进原位置并提交正文。Markdown 与富文档的图片、附件均使用上传响应中的相对路径 `href`，不使用管理端域名或短期签名地址。未完成正文回填前不发布群授权。

旧富文本 `fileId` 图片，以及 Markdown/富文本链接中的 `attachment:UUID`、`file:UUID`、受支持的旧临时文件 API 路径和签名对象地址，按引用的文件 ID 从源临时对象存储读取并校验长度与摘要。已有 data 资源解码后同样通过上传接口保存。图片和附件原始字节独立保存在私有迁移包的 `blobs/` 目录，不主动转码或裁掉动画。每个目标文档内的重复引用复用同一个资源，跨文档分别上传以保持文档权限与回收归属。普通文本、代码块、链接标签和标题不作字符串全局替换。

资源上传使用稳定的 Idempotency-Key，`registry.json` 保存请求摘要、资源 ID、href 和用户端 URL。图片、附件以接口返回上传成功并通过响应校验为成功依据；重试重放同一上传，已提交但响应丢失不会重复创建。正文回填使用目标版本并核对已有内容；发现远端编辑时停止，不覆盖。回填后通过 Markdown 导出比较包含图片及附件目标的结构，并核对上传回执。独立核验和 `finalize-check` 沿用这些检查，不重新下载图片、附件，也不要求管理员媒体读取接口。文件大小受目标 `MAGICDOC_IMAGE_MAX_SIZE`、`MAGICDOC_ATTACHMENT_MAX_SIZE` 限制；JSON 正文仍受 1 MiB 限制，但图片和附件字节走 multipart，不计入正文体积。

旧迁移包若已按内嵌 data 图片提交创建请求，续跑会核对并保留原创建请求及正文方案，不切换上传流程、不重建文档。Go 命令在 import/finalize 时按包中图片格式兼容重建旧 GIF/WebP 转 PNG 的来源证据，只有新鲜读取的图片能重现旧包字节、摘要及转换警告时才接受，随后仍核对完整来源摘要；新包继续保留原图字节及动画。含文档链接的旧回填也按已记录摘要或目标现有正文确认；响应丢失后仍可恢复。内嵌图片字节包含在正文比较中，变化会阻止成功；已导入包仍可补齐文档管理授权。新建迁移不采用内嵌方案。

DOCX、XLSX、PPTX、PDF、VSDX 原文件通过 `POST /admin/v1/documents/upload` 上传，保存原二进制内容（包括文件内部图片）。创建请求与源摘要绑定，核验时通过管理员下载接口重新计算摘要，内容变化即报告冲突。目标要求标题带格式后缀；缺少时迁移补上，并按补全后的名称核验。源文件导出上限暂为 256 MiB。DOCX 单文件离线导出仍由原 export-cli 提供，不作为旧富文本批量迁移的中间格式。

管道表格无法保留单元格内代码块的块结构与换行。单元格或表头中直接包含代码块，或经列表、引用等嵌套包含代码块时，导出报告 `table_code_block_not_supported`，保留原始快照并阻止整包导入，需处理该文档后重新导出。表格中的行内代码和表格外的代码块仍可正常转换。

单元格仅支持一个段落中的文本、行内格式和显式换行。标题、列表、引用、水平分隔线、嵌套表格及多个段落等无法保留的块结构报告 `table_block_structure_not_supported`，同样保留原始快照并阻止整包导入，不将块语法当作普通文字写入目标。

普通外部网页链接原样保留。外部图片、可识别的文件链接需先离线取得原始字节，并在 Go 命令的 export/import/finalize 阶段传入同一份 `--resource-assets /path/to/external-assets.json`。清单中明确列出的 HTTP(S) 或相对 URL 按附件处理，不依赖文件后缀；无后缀的签名下载地址和 .bin 等地址同样上传并回填稳定链接，代码中的同名文本不处理。文件为以原 URL 为键的 JSON 映射，值优先使用 `{"mime":"application/octet-stream","file":{"path":"files/report.bin","size":123,"sha256":"字节摘要"},"sha256":"字节摘要"}`；文件路径相对于清单所在目录，必须位于该目录内。原有 `{"mime":"image/png","data":"Base64原始字节","sha256":"字节摘要"}` 写法仍兼容，新导出时会转为独立文件。离线清单的原始资源合计上限为 500 MiB；该文件必须与迁移包同样私密保存。命令将文件内容流式复制到包内，将引用合入 `source.json.assets` 并纳入来源摘要，不应直接修改已导出的包。导出器不会抓取正文中的任意网络地址，缺失字节会阻塞。已识别的旧文档链接按包内目标映射两阶段回填，支持跨项目和循环引用，不改动代码块或普通文本；旧令牌、查询参数及锚点不复制到新链接。原始 HTML 属性中的旧文档链接和私有资源引用暂不自动改写，预检查明确阻塞，需先转换为可处理的 Markdown 引用或完成资源迁移。包外引用、未识别的旧私有附件地址继续阻塞，不删掉引用后导入。意外远端绑定会作为来源异常报告；Office 原文件仅在实际存在时需单独处理。预检查在任何目标创建前拒绝有阻塞的包。标题超限、会被目标规范化的标题、身份冲突、目录环及源数据缺失同样阻塞。

原 Markdown 在文档链接和资源链接的计划替换后按字节摘要核验；富文本通过目标 Markdown 导出核验，解析后比较正文、格式结构、代码、链接和图片目标，允许等价 Markdown 语法规范化，实际内容变化仍报告冲突。

## 目标资源 API 与来源边界

Markdown 与在线富文档统一使用“创建空白文档 → 获取 ID → 上传资源 → 替换链接 → 按版本更新正文”的流程。上传不传 `append`，不会改变正文或版本；保留每个图片、附件在原文中的位置，同一篇文档的重复引用共用上传结果。已有普通账号编辑导致内容或版本不符合迁移预期时停止，不覆盖。Markdown 保持原来的文件类型与编辑方式。

目标需支持 Markdown 的图片与附件上传，以及 PNG、JPEG、GIF、BMP、WebP、AVIF 图片原件。正文及引用跟踪、复制、回收和权限由 MagicDoc 管理。源端图片单个上限仍为 10 MiB，目标部署可配置更严格限制；遇到上传拒绝则保留迁移回执供排障重试。未知格式和缺失资源仍会阻塞，不回退为保留旧私有下载地址。

原始 HTML 内的资源暂不自动改写，报告 `html_resource_migration_required`；需先转换为可处理的 Markdown 引用后再导出。外链资源需提供上文所述离线字节清单，迁移不会自动下载任意正文 URL。

## 维护与权限边界

export/import 运行期间持有 PostgreSQL 全局排他咨询锁及源表 SHARE 锁，有在途写入则 NOWAIT 失败；锁是全库范围，会影响其他项目业务。命令退出释放命令期间的表锁；如已执行 freeze，持久保护继续生效，finalize 后永久阻止旧文档写入。账号和群成员表不锁定，撤权仍需目标实时身份检查。操作者须在整个执行和验收期间维持源及目标维护，避免新旧双写。

import 持锁重读来源并比较导出摘要，变化则拒绝。对已 completed 的项目，还会在任何远端写入前核对数据库保存的目标地址与来源摘要；更换包目录不能绕过该回执，目标或摘要不一致时拒绝导入。群组绑定和状态证据仅涵盖迁移项目关联的群组，相关授权变化会使摘要失效，无关群组变化不影响摘要。registry.json 保存目标 ID、创建请求摘要、授权回执及阶段；稳定幂等键恢复提交后响应丢失。目标正文已有新编辑时报告冲突，不覆盖。权限 PUT 超时只有在已确认目标维护仍有效时才能重试，不能并行修改授权。

迁移包包含私有正文和来源证据，目录 0700、文件 0600，不保存用户登录凭据。相同包目录锁阻止并发写入；进程崩溃留下 .migration-lock 时，先确认旧进程和在途请求结束，再人工移除锁。跨包参数变化导致 409 时停止，不换键重复创建。

尚未实现跨批次统一登记簿、多维护域切换协调及历史评论归档。权限验证目前基于 PUT 响应，缺少独立 ACL 读取和真实用户验收；正式开放前需验证群成员、非成员及退群用户，再通过 finalize 确认完成，保持旧源不可写。

目标部署需包含文件上传、图片/附件上传和原文件下载 API，例如 MagicDoc [9712aaf4c996d8e319f6cddfb8f83238b847ff7c](https://github.com/chaitin/MagicDoc/tree/9712aaf4c996d8e319f6cddfb8f83238b847ff7c) 或等价更新，其中已包含 Markdown 资源上传和 WebP/AVIF 支持。旧版本需先更新后迁移。

目标部署需支持文档 `group/admin` 授权，例如 MagicDoc [8604ca15a29580005163148bad0d50e5727cd01e](https://github.com/chaitin/MagicDoc/tree/8604ca15a29580005163148bad0d50e5727cd01e) 或等价更新；同时需包含 [c7d949639ff7761809c78c6bffddb19ddd0f5098](https://github.com/chaitin/MagicDoc/tree/c7d949639ff7761809c78c6bffddb19ddd0f5098) 或等价更新，以保留同名 Markdown 原标题；旧版自动改名会被元数据核验拒绝。接口以对应版本的[管理员 API](https://github.com/chaitin/MagicDoc/blob/main/docs/admin-api.md)为准。

## 导出与导入失败后的恢复

已按旧版 Base64 内嵌方案导入的图片包保留原包与回执即可续跑及完成确认，不会在重跑时自动改为上传资源。来源确有变化或无法重现原创建方案时仍拒绝，不通过删除回执或换幂等键绕过保护。

导出被中断、写盘失败或生成的包不完整时，保留失败目录以便核对，释放磁盘空间或排除故障后，选择一个不存在的新目录重新执行 export；同一目录会拒绝覆盖。不要把半成品目录交给 import，也不要手工补写 manifest。

导入遇到接口超时、429/5xx、响应丢失或本地回执写入失败时，维持目标维护窗口，排除故障后使用相同来源实例、相同包目录和相同目标重新执行 import。已有 registry.json 和稳定幂等键用于找回已提交的创建操作；正文回填会检查目标版本及内容，权限写入重新核对完整授权响应。部分知识库已授权时仍需保持维护，不能提前对外开放。

导入进程崩溃后，如果报 .migration-lock 已存在，先确认旧迁移进程确已退出且远端在途操作已经结束，再只移除该锁目录并重跑。不要删除 registry.json、更换幂等键或重建包来绕过冲突。目标正文出现新编辑或来源摘要变化时应停止核对，不能用反复重试覆盖变化。

## 真实管理服务集成检查

先在隔离 PostgreSQL 数据库上启动独立 MagicDoc admin 进程，再执行以下命令。脚本会创建一次性测试资源；仅用于可整体丢弃的测试数据库，不用于现有部署。

```sh
MAGICDOC_MIGRATION_ISOLATED_ADMIN_URL="$ISOLATED_DOCUMENT_ADMIN_URL" \
  node tools/document-migration/scripts/check-admin-integration.mjs
```

覆盖富文本在线导入、图片及附件真实上传、稳定链接回填、含图片的 DOCX 原文件上传与下载摘要、资源下载鉴权及回收引用、合并表格、个人归属、同名文档、目录层级、循环引用、知识库群组编辑与文档群组管理授权、重复执行及提交后响应丢失的恢复。

在隔离 PostgreSQL 和上述 MagicDoc 管理服务版本上验证富文档及 Markdown 的真实图片/附件上传、原位置回填、WebP/AVIF 原件、下载字节、资源保留与访问权限；源端使用一次性 S3 兼容读服务，完整执行冻结、导出、导入、核验和重复完成确认，也覆盖离线外链资源清单。迁移工具的 Node 测试、类型检查、构建及 Go 迁移/配置模块测试通过。此验证使用一次性模拟旧数据，不代表任何现有部署的数据已经迁移。

## 本地模拟数据验收

```sh
python3 tools/document-migration/scripts/check-local-acceptance.py \
  --magicdoc-source /absolute/path/to/MagicDoc
```

脚本自动创建并清理隔离 PostgreSQL，启动真实 MagicDoc 管理实现，检查迁移资源和模拟普通用户权限（包括群成员删除、恢复迁移文档），再执行完整 Go 命令链。需预先安装工具依赖。测试使用模拟身份服务，不访问现有业务数据。模拟身份服务不验证真实 OIDC 登录及部署账号目录，正式开放前仍需真实账号权限验收。
