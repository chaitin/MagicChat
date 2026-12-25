# 移动端开发约定

- 移动端使用 React Native 和 Expo Router，仅面向 Android 和 iOS。浏览器客户端在 `../web` 独立维护。
- 路由文件只负责页面入口和参数传递。通用界面放在 `src/components`，功能代码放在 `src/features`，共享配置和上下文分别放在 `src/config` 和 `src/providers`。
- 优先复用 `src/xgui` 的组件、尺寸和变体，使用 `useXGUITheme()` 读取明暗主题色。自定义交互可组合 React Native 原生组件。未经明确要求，不引入第二套样式系统。
- 图标从 `@hugeicons/core-free-icons/dist/esm/<图标名>` 按需导入，由 `src/components/icons/app-icon.tsx` 统一渲染，避免导入整个图标库。
- 带文本输入的表单页面使用 `src/components/layout/keyboard-aware-screen.tsx`，保持两端的键盘避让和滚动行为一致。
- 跨功能复用的纯业务和展示规则放在 `src/domain`。`src/domain`、`src/application` 和 `src/adapters` 不得反向导入 `src/features`。
- 业务通过 `src/adapters/sdk` 接入 SDK。认证请求、实时同步和资源读取绑定当前会话的服务器 ID、地址和用户 ID，不得使用可变的服务器选择状态。
- 退出登录和身份失效由 `src/application/session` 与 `src/providers/sdk-workspace.tsx` 协调处理。页面不得自行管理凭据、另建连接或清理其他账号的数据。
