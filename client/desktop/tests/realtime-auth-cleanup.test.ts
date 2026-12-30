import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import { AuthFailure, isAuthenticationFailure } from "../src/shared/auth.ts"

function fixture(state: any, failSave = false) {
  let cookiesCleared = 0
  let closed = 0
  let invalidations = 0
  let saved: any
  const exports: any = {}
  const source = readFileSync(new URL("../src/main/auth-controller.ts", import.meta.url), "utf8")
  runInNewContext(
    ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    {
      exports,
      require: (name: string) => {
        if (name === "../shared/auth") return { AuthFailure, isAuthenticationFailure }
        if (name === "./auth/app-config-store") return { accountKey: () => "current" }
        if (name === "./auth/third-party-auth")
          return {
            clearServerAuthCookies: async () => {
              cookiesCleared++
            },
          }
        return {}
      },
    },
  )
  const controller = Object.create(exports.AuthController.prototype)
  Object.assign(controller, {
    initialization: Promise.resolve(),
    busy: false,
    accountEvents: { onAccountInvalidated: () => invalidations++ },
    config: {
      accountSessions: { current: { credential: "invalid" }, other: { credential: "valid" } },
      lastAccountKey: "current",
    },
    configStore: {
      save: async (config: any) => {
        if (failSave) throw new Error("保存失败")
        saved = config
      },
    },
    active: {
      targetId: "target",
      server: { url: "https://example.test" },
      user: { id: "user" },
      credential: {},
      session: {},
    },
    accountRuntime: {
      getSyncState: () => state,
      close: () => {
        closed++
      },
    },
  })
  return {
    controller,
    saved: () => saved,
    cookiesCleared: () => cookiesCleared,
    closed: () => closed,
    invalidations: () => invalidations,
  }
}

test("认证失效返回登录移除当前持久凭据和自动恢复指针，不影响其他账号", async () => {
  const f = fixture({ state: "failed", error: { code: "unauthorized" } })
  await f.controller.leaveRealtime("target")
  assert.equal(f.saved().accountSessions.current, undefined)
  assert.equal(f.saved().accountSessions.other.credential, "valid")
  assert.equal(f.saved().lastAccountKey, null)
  assert.equal(f.cookiesCleared(), 1)
  assert.equal(f.closed(), 1)
  assert.equal(f.invalidations(), 1)
  assert.equal(f.controller.active.credential, null)
  assert.equal(f.controller.active.user, null)
})

test("注销等待录屏清理完成后再交还账号", async () => {
  const { controller } = fixture({ state: "ready" })
  let cleanup!: () => void
  const pending = new Promise<void>((resolve) => {
    cleanup = resolve
  })
  let revoked = false
  controller.accountEvents.onAccountInvalidated = () => pending
  controller.revokeCredential = async () => {
    revoked = true
  }
  controller.active.session = {
    clearStorageData: async () => {},
    cookies: { flushStore: async () => {} },
  }
  controller.forgetStoredAccount = async () => {}
  const task = controller.signOut("target")
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(revoked, false)
  assert.equal(controller.isSigningOut(), true)
  cleanup()
  await task
  assert.equal(revoked, true)
})

test("退出开始就撤销账号操作，不能等远端凭据撤销返回", async () => {
  const f = fixture({ state: "ready" })
  f.controller.revokeCredential = async () => {
    assert.equal(f.invalidations(), 1)
    assert.equal(f.controller.isSigningOut(), true)
    throw new Error("网络不可用")
  }
  await assert.rejects(f.controller.signOut("target"), /网络不可用/)
  assert.equal(f.closed(), 0)
  assert.equal(f.controller.isSigningOut(), false)
})

test("退出期间的快捷键和聊天框请求都被拦截，包括运行时销毁后的异步清理", async () => {
  const { controller } = fixture({ state: "ready" })
  const main = readFileSync(new URL("../src/main/index.ts", import.meta.url), "utf8")
  const begin = main.indexOf("const captureScreenshot =")
  const end = main.indexOf("const shortcuts = new ShortcutManager", begin)
  assert.ok(begin > 0 && end > begin)
  let captures = 0
  const capture = runInNewContext(main.slice(begin, end) + ";captureScreenshot", {
    auth: controller,
    powerMonitor: { getSystemIdleState: () => "active" },
    desktopUnavailable: false,
    startShortcutTrace: () => undefined,
    traceShortcut: false,
    screenshotProvider: { capture: () => captures++ },
  })
  const attempt = async () => {
    await capture(true)
    await capture(false)
    assert.equal(captures, 0)
  }
  controller.revokeCredential = attempt
  controller.active.session = { clearStorageData: attempt, cookies: { flushStore: attempt } }
  controller.forgetStoredAccount = attempt
  await controller.signOut("target")
  assert.equal(controller.isSigningOut(), false)
  await capture(true)
  assert.equal(captures, 1)
})

test("切换账号销毁旧运行时时通知一次，重复清理不误伤新请求", () => {
  const f = fixture({ state: "ready" })
  f.controller.destroyAccountRuntime()
  f.controller.destroyAccountRuntime()
  assert.equal(f.invalidations(), 1)
})

test("主动离开临时故障遮罩不删除保存的账号", async () => {
  const f = fixture({ state: "loading", phase: "waiting" })
  await f.controller.leaveRealtime("target")
  assert.equal(f.saved(), undefined)
  assert.ok(f.controller.config.accountSessions.current)
  assert.equal(f.cookiesCleared(), 0)
  assert.equal(f.closed(), 1)
})

test("凭据清理保存失败必须上报，保留状态以允许重试", async () => {
  const f = fixture({ state: "failed", error: { code: "unauthorized" } }, true)
  await assert.rejects(f.controller.leaveRealtime("target"), /保存失败/)
  assert.equal(f.closed(), 0)
  assert.ok(f.controller.active.user)
  assert.equal(f.controller.busy, false)
})
