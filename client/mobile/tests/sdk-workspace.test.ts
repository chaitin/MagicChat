import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { test } from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import { createElement, type ReactNode } from "react"
import { createSessionSignals } from "../src/application/session/session-signals.ts"
import { stateProjection } from "../../sdk/typescript/common/state.ts"

const load = createRequire(import.meta.url)
const { renderToStaticMarkup } = load("react-dom/server")
const passthrough = ({ children }: { children: ReactNode }) => children
const unsupported = () => assert.fail("独立包不能挂载旧账号、连接、业务数据或推送")

// 用真实 React 渲染入口决策，原生控件和网络提供者只作为可观察的边界。
function screen<T = Record<string, React.ComponentType>>(
  file: string,
  modules: Record<string, unknown>,
  env: Record<string, string> = {},
  dev = false,
) {
  const source = readFileSync(new URL("../src/" + file, import.meta.url), "utf8")
  const code = ts.transpileModule(source, {
    fileName: file,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText
  const exports = {} as T
  runInNewContext(code, {
    exports,
    __DEV__: dev,
    process: { env },
    require: (id: string) => {
      if (id === "react" || id === "react/jsx-runtime") return load(id)
      if (id === "@/navigation/runtime-route") return screen("navigation/runtime-route.tsx", modules)
      if (!(id in modules)) throw Error("未声明依赖：" + id)
      return modules[id]
    },
  })
  return exports
}

test("应用读取跟随本次联网周期：模拟离线不派发，恢复后拒绝旧回执，断线不误判为手动离线", async () => {
  const sdk = stateProjection()
  sdk.starting()
  sdk.started(true)
  const signals = createSessionSignals(sdk.api, false)
  const pending = Promise.withResolvers<string>()
  let calls = 0, current = true, local = false
  const scope = { isCurrent: () => current, generation: 1, applicationCycle: signals.applicationCycle }
  const { useApplicationAccess } = screen<
    typeof import("../src/application/session/use-application-access.ts")
  >("application/session/use-application-access.ts", {
    "@/providers/sdk-workspace": { useSessionScope: () => scope },
    "@/adapters/sdk/target": { sdkAvatarServer: () => ({}) },
    "../../../modules/magicchat-sdk": {
      getSDKBridge: () => ({ appReader: () => async () => (++calls === 1 ? pending.promise : "新数据") }),
    },
    "./accounts": { needsVerification: () => local },
  })
  let read!: ReturnType<typeof useApplicationAccess>["read"]
  function Probe() {
    read = useApplicationAccess({ client: {}, account: { user: { id: "test" } } } as never).read
    return null
  }
  renderToStaticMarkup(createElement(Probe))
  const load = () => read("projectList", null, new AbortController().signal)
  sdk.event("connection.changed", "ready")
  const late = load()
  sdk.network(false)
  signals.receive({ name: "connection.changed", data: "ready" }) // 旧连接事件不能覆盖 SDK 的许可
  signals.network(true)
  await assert.rejects(load(), /offline/)
  assert.equal(calls, 1)
  sdk.network(true)
  pending.resolve("迟到的旧数据")
  await assert.rejects(late, /offline/)
  assert.equal(await load(), "新数据")
  sdk.event("connection.changed", "disconnected")
  assert.equal(await load(), "新数据")
  local = true
  await assert.rejects(load(), /offline/)
  current = false
  await assert.rejects(load(), { code: "account_changed" })
  assert.equal(calls, 3)
})

test("存储升级只处理检查到的旧数据或断点，退出或检查异常时不执行清理，复核失败不放行", async () => {
  for (const [initial, active, result, allowed, writes] of [
    ["ready", true, "ready", true, 0],
    ["consent", true, "ready", true, 1],
    ["interrupted", true, "ready", true, 1],
    ["consent", false, "ready", false, 0],
    ["blocked", true, "ready", false, 0],
    ["unknown", true, "ready", false, 0],
    ["interrupted", true, "blocked", false, 1],
    ["consent", true, "consent", false, 1],
  ] as const) {
    let checked = false, removals = 0
    const { prepareProductStorage } = screen<typeof import("../src/adapters/sdk/reset.ts")>("adapters/sdk/reset.ts", {
      "../../../modules/magicchat-sdk": {
        async prepareProduct(execute: boolean) {
          if (!execute) {
            checked = true
            return initial
          }
          assert.ok(checked, "不能跳过检查直接清理")
          removals++
          return result
        },
      },
    })
    assert.equal(await prepareProductStorage(() => active), allowed, initial)
    assert.equal(removals, writes, initial)
  }
})

test("Android 和 iOS 产品与候选先检查重置，未识别的宿主和关闭的调试包都不回退", () => {
  for (const [applicationId, os, dev, candidate, expected] of [
    ["cloud.baizhi.chat", "ios", false, "1", "门控独立"],
    ["cloud.baizhi.chat.sdkcandidate", "ios", false, "0", "门控独立"],
    ["cloud.baizhi.chat.sdkdebug", "ios", false, "1", "独立"],
    [null, "web", false, "0", "禁用"],
    [null, "android", true, "1", "禁用"],
    ["cloud.baizhi.chat", "android", false, "0", "门控独立"],
    ["cloud.baizhi.chat.sdkcandidate", "android", false, "0", "门控独立"],
    ["cloud.baizhi.chat.sdkdebug", "android", true, "0", "独立"],
    ["cloud.baizhi.chat.sdkdebug", "android", false, "1", "独立"],
    ["cloud.baizhi.chat.sdkdebug", "android", false, "0", "禁用"],
  ] as const) {
    let admitted = false
    const { AppProviders } = screen(
      "providers/app-providers.tsx",
      {
        "@/config/sdk-mode": screen("config/sdk-mode.ts", {
          "expo-application": { applicationId },
          "react-native": { Platform: { OS: os } },
        }),
        "@/features/bootstrap/sdk-reset-gate": {
          SDKResetGate: ({ children }: { children: ReactNode }) =>
            admitted ? createElement("div", null, children) : "等待初始化",
        },
        "react-native": { View: passthrough },
        "react-native-gesture-handler": { GestureHandlerRootView: passthrough },
        "react-native-safe-area-context": { SafeAreaProvider: passthrough },
        "@/diagnostics/mobile-perf": { startMobilePerfMonitoring() {} },
        "@/providers/app-theme-provider": {
          AppThemeProvider: ({ children }: { children: (s: string) => ReactNode }) => children("light"),
        },
        "@/providers/server-provider": { ServerProvider: passthrough },
        "@/providers/app-blur-target": { AppBlurTargetProvider: passthrough },
        "@/xgui": { XGUIToastProvider: passthrough },
        "@/xgui/theme/colors": { xguiColors: { light: {} } },
        "@/providers/sdk-workspace": {
          SDKWorkspaceProvider: ({ enabled }: { enabled: boolean }) => (enabled ? "独立" : "禁用"),
        },
      },
      { EXPO_PUBLIC_SDK_CANDIDATE: candidate },
      dev,
    )
    if (expected === "门控独立") assert.equal(renderToStaticMarkup(createElement(AppProviders)), "等待初始化")
    admitted = true
    assert.equal(
      renderToStaticMarkup(createElement(AppProviders)),
      expected === "门控独立" ? "<div>独立</div>" : expected,
    )
  }
})

test("首次登录或恢复成功后不再显示登录表单，只有主动添加账号可以留在登录页", () => {
  const sdk: { session: object | null } = { session: null }
  let mode: string | undefined
  let ordinary = false
  let formRenders = 0
  const { default: Login } = screen("app/login.tsx", {
    "expo-router": {
      useLocalSearchParams: () => ({ mode }),
      Redirect: ({ href }: { href: string }) => href,
    },
    "@/features/auth/login-screen": { LoginScreen: () => "普通登录" },
    "@/features/accounts/sdk-account-screens": {
      SDKLoginScreen: () => {
        formRenders++
        return "独立登录"
      },
    },
    "@/providers/sdk-workspace": { useAccountControls: () => (ordinary ? null : sdk) },
    "@/providers/server-provider": {
      useServers: () => ({ selectedServer: { id: "test", url: "https://example.test" } }),
    },
  })
  const render = () => renderToStaticMarkup(createElement(Login))
  assert.equal(render(), "独立登录")
  sdk.session = {}
  assert.equal(render(), "/messages")
  assert.equal(formRenders, 1)
  mode = "add-account"
  assert.equal(render(), "独立登录")
  mode = undefined
  sdk.session = null
  assert.equal(render(), "独立登录")
  ordinary = true
  assert.equal(render(), "")
})

test("SDK 业务栈失效时收回所有页面；登录后使用原版二级路由", () => {
  const workspace: { session: object | null } = { session: null }
  const routes: string[] = []
  const Stack = Object.assign(passthrough, {
    Protected: ({ guard, children }: { guard: boolean; children: ReactNode }) => (guard ? children : null),
    Screen: ({ name }: { name: string }) => {
      routes.push(name)
      return null
    },
  })
  const { default: Layout } = screen("app/(app)/_layout.tsx", {
    "expo-router": { Stack, Redirect: ({ href }: { href: string }) => href, useRouter: () => ({}), usePathname: () => "/messages" },
    "react-native": { Platform: { OS: "web" } },
    "@/providers/integration-provider": { IntegrationProvider: passthrough, useIntegrationModules: () => null },
    "@/features/rtc/rtc-provider": { MobileRTCProvider: passthrough },
    "@/features/documents/document-surface": { DocumentSurfaceHost: passthrough, useRetainedDocumentSurface: () => false },
    "@/providers/sdk-workspace": { useSessionScope: () => workspace },
    "@/features/chat-records/chat-record-provider": { ChatRecordProvider: unsupported },
    "@/xgui": { useXGUITheme: () => ({ colors: {} }) },
  })
  assert.equal(renderToStaticMarkup(createElement(Layout)), "/login")
  assert.deepEqual(routes, [])
  workspace.session = {}
  renderToStaticMarkup(createElement(Layout))
  for (const name of [
    "(drawer)",
    "conversation/[conversationId]",
    "storage",
    "profile",
    "contacts/[category]",
    "office/projects",
    "conversation/[conversationId]/details",
    "search",
    "account-deactivation",
    "qr-scanner",
    "send-to",
    "profile-nickname",
    "chat-records/[recordId]",
    "entity/[entityType]/[entityId]",
    "conversation/[conversationId]/report",
    "conversation/[conversationId]/add-members",
    "conversation/[conversationId]/edit-group/[field]",
  ])
    assert.ok(routes.includes(name), name)
})

test("独立会话尚未恢复或已失效时不挂载任一业务容器", () => {
  const { default: Page } = screen("app/(app)/conversation/[conversationId].tsx", {
    "@/providers/sdk-workspace": { useSessionScope: () => ({ session: null }) },
    "@/features/conversation/conversation-screen": { ConversationScreen: unsupported },
    "@/navigation/conversation-routes": { SDKConversationRoute: unsupported },
  })
  assert.equal(renderToStaticMarkup(createElement(Page)), "")
})

test("九个二级入口分别渲染当前运行时的页面，不向普通认证回退", () => {
  const session = {}
  let sdk = true
  const page = (props: {
    session?: object
    kind?: string
    page?: string
    report?: boolean
    nickname?: boolean
  }) => {
    if (!props.kind) assert.equal(props.session, session)
    return props.kind ?? props.page ?? (props.report ? "report" : props.nickname ? "nickname" : "未知")
  }
  for (const [file, feature, component, expected] of [
    ["image-preview", "image-preview/image-preview-screen", "ImagePreviewScreen", "image-preview"],
    ["video-preview", "video-preview/video-preview-screen", "VideoPreviewScreen", "video-preview"],
    ["(app)/send-to", "send-to/send-to-screen", "SendToScreen", "send-to"],
    ["(app)/chat-records/[recordId]", "chat-records/chat-record-screen", "ChatRecordScreen", "chat-records"],
    [
      "(app)/entity/[entityType]/[entityId]",
      "entity-details/entity-detail-screen",
      "EntityDetailScreen",
      "entity",
    ],
    ["(app)/profile-nickname", "me/profile-nickname-screen", "ProfileNicknameScreen", "nickname"],
    [
      "(app)/conversation/[conversationId]/report",
      "conversation-report/conversation-report-screen",
      "ConversationReportScreen",
      "report",
    ],
    [
      "(app)/conversation/[conversationId]/add-members",
      "conversation-details/add-group-members-screen",
      "AddGroupMembersScreen",
      "invite",
    ],
    [
      "(app)/conversation/[conversationId]/edit-group/[field]",
      "conversation-details/group-conversation-edit-screen",
      "GroupConversationEditScreen",
      "edit",
    ],
  ]) {
    const { default: Route } = screen("app/" + file + ".tsx", {
      "expo-router": { useRouter: () => ({}) },
      ["@/features/" + feature]: { [component]: () => (sdk ? unsupported() : "普通页面") },
      "@/providers/sdk-workspace": { useSessionScope: () => (sdk ? { session } : null) },
      "@/navigation/session-page": { LivePageScreen: page },
      "@/navigation/directory-routes": { SDKDirectoryRoute: page },
      "@/navigation/conversation-routes": { SDKConversationRoute: page },
      "@/features/me/sdk-self-profile": { SDKSelfProfile: page },
    })
    sdk = true
    assert.equal(renderToStaticMarkup(createElement(Route)), expected, file)
    sdk = false
    assert.equal(renderToStaticMarkup(createElement(Route)), "", file)
  }
})

test("预检启动不恢复账号、不挂载业务容器", () => {
  const mode = screen("config/sdk-mode.ts", {
    "expo-application": { applicationId: "cloud.baizhi.chat" },
    "react-native": { Platform: { OS: "android" } },
  })
  const startup = mode.chooseStartup("cloud.baizhi.chat", "preflight")
  assert.equal(startup, "preflight")
  assert.equal(mode.chooseStartup("cloud.baizhi.chat.sdkdebug", "preflight"), "sdk")
  const providers = screen(
    "providers/app-providers.tsx",
    {
      "@/features/bootstrap/sdk-reset-gate": { SDKResetGate: unsupported },
      "@/config/sdk-mode": { startup },
      "react-native": {},
      "react-native-gesture-handler": {},
      "react-native-safe-area-context": {},
      "@/diagnostics/mobile-perf": {},
      "@/providers/app-theme-provider": {},
      "@/providers/app-blur-target": {},
      "@/providers/server-provider": {},
      "@/providers/sdk-workspace": {},
      "@/xgui": {},
      "@/xgui/theme/colors": {},
    },
    { EXPO_PUBLIC_SDK_CANDIDATE: "1" },
  )
  assert.equal(
    renderToStaticMarkup(createElement(providers.AppProviders, { preflight: "预检" }, "业务")),
    "预检",
  )
  assert.equal(renderToStaticMarkup(createElement(providers.AppProviders, null, "业务")), "")
})

test("注销路由只挂载当前登录的 SDK 表单，不调用原版注销控制器", () => {
  const workspace: { session: object | null } = { session: null }
  const { default: Route } = screen("app/(app)/account-deactivation.tsx", {
    "@/features/me/account-deactivation-screen": { AccountDeactivationScreen: unsupported },
    "@/features/accounts/sdk-deactivation-screen": {
      SDKDeactivationScreen: ({ session }: { session: object }) => {
        assert.equal(session, workspace.session)
        return "独立账号"
      },
    },
    "@/providers/sdk-workspace": { useAccountControls: () => workspace },
  })
  assert.equal(renderToStaticMarkup(createElement(Route)), "")
  workspace.session = {}
  assert.equal(renderToStaticMarkup(createElement(Route)), "独立账号")
})
