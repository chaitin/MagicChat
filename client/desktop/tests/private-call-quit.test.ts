import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"

function shutdownSource(file: string, names: string[], registration: string) {
  const source = ts.createSourceFile(
    file,
    readFileSync(new URL(file, import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  )
  const fragments: string[] = []
  const visit = (node: ts.Node) => {
    if (
      ts.isVariableStatement(node) &&
      node.declarationList.declarations.some((d) => names.includes(d.name.getText(source)))
    )
      fragments.push(node.getText(source))
    if (ts.isCallExpression(node) && node.getText(source) === registration)
      fragments.push(node.getText(source))
    ts.forEachChild(node, visit)
  }
  visit(source)
  assert.equal(fragments.length, names.length + 1)
  return ts.transpileModule(fragments.join(";\n"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
}

function fixture() {
  const state = {
    active: true,
    confirm: false,
    documents: true,
    meetings: true,
    stops: 0,
    destroyed: 0,
    errors: 0,
  }
  const closed: string[] = []
  let finish!: () => void, reject!: (error: Error) => void
  const stopped = new Promise<void>((resolve, fail) => {
    finish = resolve
    reject = fail
  })
  const app = Object.assign(new EventEmitter(), {
    quit() {
      const event = {
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true
        },
      }
      app.emit("before-quit", event)
      if (!event.defaultPrevented) state.destroyed++
    },
  })
  const integration = {
    app,
    documents: { canClose: () => state.documents },
    meetings: { canQuit: () => state.meetings },
    call: { isActive: () => state.active },
    dialog: {
      showMessageBoxSync: () => (state.confirm ? 1 : 0),
      showErrorBox: () => state.errors++,
    },
    boundClient: Promise.resolve({
      meetings: {
        control: {
          stop: async () => {
            state.stops++
            await stopped
            state.active = false
          },
        },
      },
    }),
  }
  runInNewContext(
    shutdownSource(
      "../src/main/sdk/integrations.ts",
      ["confirmCallLeave", "stoppingCall", "beforeQuit"],
      'app.prependListener("before-quit", beforeQuit)',
    ),
    integration,
  )
  const close = (name: string) => ({
    close: () => {
      closed.push(name)
    },
  })
  const main = {
    app,
    quitting: false,
    stopping: false,
    writes: { freeze: () => closed.push("freeze"), drain: async () => true },
    desktop: close("desktop"),
    platform: { ...close("platform"), afterClose: async () => closed.push("install") },
    media: close("media"),
    tasks: close("tasks"),
    controller: close("accounts"),
    integrations: {
      close() {
        closed.push("integrations")
        app.off("before-quit", app.listeners("before-quit")[0] as (...args: any[]) => void)
      },
    },
    drainEdits: async () => {
      closed.push("drafts")
    },
    dialog: { showErrorBox: () => state.errors++ },
  }
  runInNewContext(
    shutdownSource("../src/main/sdk/main.ts", ["beforeQuit"], 'app.on("before-quit", beforeQuit)'),
    main,
  )
  return { app, state, closed, finish, reject }
}
const settle = () => new Promise((resolve) => setImmediate(resolve))

test("cancelling a private-call quit vetoes every shared shutdown listener", async () => {
  const f = fixture()
  f.app.quit()
  await settle()
  assert.equal(f.state.stops, 0)
  assert.equal(f.state.destroyed, 0)
  assert.deepEqual(f.closed, [])
  assert.equal(f.state.active, true)
  f.state.confirm = true
  f.app.quit()
  await settle()
  assert.equal(f.state.stops, 1)
  assert.deepEqual(f.closed, [], "writes and accounts remain usable until call cleanup finishes")
  f.app.quit()
  await settle()
  assert.equal(f.state.stops, 1, "repeated quit cannot race another teardown")
  f.finish()
  await settle()
  assert.equal(f.state.destroyed, 1)
  assert.deepEqual(f.closed, [
    "freeze",
    "desktop",
    "platform",
    "drafts",
    "tasks",
    "media",
    "integrations",
    "accounts",
    "install",
  ])
})

test("failed call cleanup leaves the application and writes intact and permits retry", async () => {
  const f = fixture()
  f.state.confirm = true
  f.app.quit()
  await settle()
  f.reject(Error("cleanup failed"))
  await settle()
  assert.equal(f.state.errors, 1)
  assert.equal(f.state.destroyed, 0)
  assert.deepEqual(f.closed, [])
  f.state.active = false
  f.app.quit()
  await settle()
  assert.equal(f.state.destroyed, 1)
})

for (const veto of ["documents", "meetings"] as const)
  test(`${veto} cancellation also preserves the shared runtime`, async () => {
    const f = fixture()
    f.state.active = false
    f.state[veto] = false
    f.app.quit()
    await settle()
    assert.deepEqual(f.closed, [])
    assert.equal(f.state.destroyed, 0)
    f.state[veto] = true
    f.app.quit()
    await settle()
    assert.equal(f.state.destroyed, 1)
  })
