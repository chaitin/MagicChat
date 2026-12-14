import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import { AuthFailure, isAuthenticationFailure } from "../src/shared/auth.ts"

function fixture(state: any, failSave = false) {
  let cookiesCleared = 0
  let closed = 0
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
  assert.equal(f.controller.active.credential, null)
  assert.equal(f.controller.active.user, null)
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
