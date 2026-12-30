# Web 表情包开发清单

与 [接入计划](plan.md) 配套。除特别说明，路径和命令均以 client/web 为基准。以下均为计划任务，不表示已执行。阶段内各任务完成后检查 pnpm typecheck；每个检查点验证构建。

## 任务 1：确认 Web 使用新版 SDK

核对 SDK 源码、类型声明、Worker 和 WASM 一致，更新 Web 测试替身，保持独立工作区不启动聊天 SDK。

依赖：无 · 范围：S  
涉及：client/web/vite.config.ts:35、client/web/tsconfig.sdk.json:10、client/web/src/sdk/（仅按需调整）

**验收**
- [ ] Web 主窗口可取得 stickers、messages.sendSticker；旧测试替身缺少新方法时只补所需能力。
- [ ] 无聊天 SDK 的独立工作区无新增请求。

**验证**
- [ ] 先在 client/sdk 执行 npm run build，再在 client/web 运行 pnpm typecheck、pnpm build；手动确认主窗口加载当前版本资源。

## 任务 2：让 Web 识别表情和转发记录

补齐协议、Web 消息类型、正文转换、递归转发和摘要回退。

依赖：1 · 范围：M  
涉及：src/lib/client-api/{types,message-normalizers,messages}.ts、src/sdk/messages.ts、相关测试

**验收**
- [ ] 普通消息、待发和嵌套转发保留 stickerId；无效消息走既有错误处理，不发起图片请求。
- [ ] 确认消息使用服务端摘要，未确认回退为 [表情]，撤回后不显示原名称。

**验证**
- [ ] 新增并运行 pnpm exec vitest run sticker-message；手动查看引用、历史记录和搜索定位结果。

## 任务 3：展示可见表情与预览

实现共用的图片持有 Hook 与展示组件，接入消息正文和气泡。

依赖：2 · 范围：M  
涉及：src/sdk/use-sticker-image.ts、src/features/chat/messages/{sticker-image,message-body}.tsx、src/components/conversation/conversation-message.tsx、src/features/chat/messages/message-equality.ts

**验收**
- [ ] 透明静图和动图显示正常，有等比占位、失败重试和放大预览；普通图片列表不出现表情。
- [ ] 多个视图独立释放，离屏、关闭、切账号和迟到回执不泄漏或串图。

**验证**
- [ ] 新增并运行 pnpm exec vitest run sticker-image；浏览器里滚动、清理缓存、快速切换会话并检查公开资源请求。

### 评审检查点 1

- [ ] 接收、嵌套转发与图片持有验证通过。
- [ ] pnpm test 与 pnpm build 通过，人工确认后再推进。

## 任务 4：接通发送命令

在 Web 数据上下文和共用发送控制器中转发 stickerId 与引用 ID，复用 SDK 队列和原任务重试。

依赖：2 · 范围：M  
涉及：src/lib/client-data-context.ts、src/features/chat/{message-senders,use-chat,composer-send}.ts、相关测试

**验收**
- [ ] 主窗口无直连消息 HTTP，未授权或禁言时不发送。
- [ ] 不触发文字草稿提交，受理后只清除原引用；失败重试复用原 localId。

**验证**
- [ ] 新增并运行 pnpm exec vitest run composer-send；验证受理过程中切换引用不会丢新引用。

## 任务 5：接入只在用户打开时刷新的表情面板

新增聊天专用面板，复用原有 Emoji 组件。封装 watch、refresh、空态和错误提示。

依赖：3 · 范围：M  
涉及：src/features/chat/stickers/ 下的目录 Hook、面板及测试；src/components/expression-picker.tsx（复用）

**验收**
- [ ] 进入表情包标签时先读本地，本次打开只主动刷新一次，保留手动刷新；不因滚动、重连、Emoji 或回应而刷新。
- [ ] 只加载可见项；无缓存、空收藏和刷新失败状态可区分。

**验证**
- [ ] 新增并运行 pnpm exec vitest run sticker-picker expression-picker；检查请求次数和关闭后的订阅释放。

## 任务 6：在主聊天和话题启用表情发送

将同一个选择面板和发送回调接入主聊天和话题抽屉。

依赖：4、5 · 范围：M  
涉及：src/pages/chat-page.tsx、src/components/conversation-panel.tsx、src/components/conversation/{topic-drawer,conversation-panel-composer}.tsx、相关测试

**验收**
- [ ] 点表情直接发送并保留面板；原文字、@ 提及和编辑模式不变。
- [ ] 禁言、只读话题、多选、历史定位、离线待发与重试沿用现有规则；消息回应仍只支持 Emoji。

**验证**
- [ ] 运行 pnpm exec vitest run composer-send sticker-picker expression-picker；主聊天和话题各手测引用、连发、失败和撤回。

### 评审检查点 2

- [ ] 主聊天和话题完成一发一收，原 Emoji 与回应保持不变。
- [ ] pnpm test 与 pnpm build 通过，人工确认后再推进。

## 任务 7：收藏已有表情与取消收藏

在表情右键或更多菜单添加收藏入口，在我的表情中提供移除。

依赖：6 · 范围：M  
涉及：src/features/chat/messages/{use-message-menu,message-copy}.ts、src/components/message-action-menu.tsx、src/features/chat/stickers/ 目录操作和测试

**验收**
- [ ] 收藏已有表情只提交 ID，不复制文件；重复收藏不增加条目。
- [ ] 未确认、已撤回或不可用的消息不出现错误入口；取消收藏后仍能查看历史消息。

**验证**
- [ ] 新增并运行 pnpm exec vitest run sticker-actions；浏览器验证内置表情、他人自定义表情、移除与重新收藏。

## 任务 8：上传自定义表情

我的表情增加上传入口、名称、预览、格式处理、错误映射和公开资源提示。

依赖：5 · 范围：M  
涉及：src/features/chat/stickers/ 下的上传弹窗、图片准备工具及测试、src/sdk/errors.ts

**验收**
- [ ] 透明 PNG、JPEG 可转 WebP，合规动态 WebP 不改变字节；超限或动画不受支持时明确提示。
- [ ] 限制重复提交；syncPending、结果未知、主动离线和满额提示不同，不自动重复上传。

**验证**
- [ ] 新增并运行 pnpm exec vitest run sticker-upload；浏览器核验透明、动画、512 KiB 边界与上传后无重复下载。

## 任务 9：从聊天图片制作表情并验收

对已确认图片从 SDK 持有本地文件，复用上传对话框。补充浏览器回归与 Web 说明。

依赖：7、8 · 范围：M  
涉及：src/features/chat/messages/use-message-menu.ts、src/features/chat/stickers/ 图片导入、scripts/sdk-browser.mjs、README.md、相关测试

**验收**
- [ ] 打开预览不会上传，确认后才创建公开资源；取消或失败时释放附件，原图过期有提示。
- [ ] 确认聊天主窗口无业务直连，换号不串图，缓存清理保留已持有资源；真实部署验证 OSS CORS。

**验证**
- [ ] 运行 pnpm lint、pnpm test、pnpm build --outDir dist-sdk；按 client/web/README.md:69 的浏览器检查及配套测试服务验收。

### 评审检查点 3

- [ ] 个人表情增删、上传、离线和跨域资源验证通过；记录未验证项。
- [ ] pnpm test 与 pnpm build 通过，人工确认后再推进。
