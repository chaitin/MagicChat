import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import test from "node:test"
import ts from "typescript"

const code = ts.transpileModule(
  readFileSync(new URL("../src/renderer/features/rtc/private-call.tsx", import.meta.url), "utf8"),
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText
function fixture() {
  const requests: any[] = []
  const state = {
    selected: {
      id: "existing",
      kind: "call",
      status: "active",
      conversation_id: "direct",
      allowed_actions: ["join", "leave"],
      members: [],
      lease: null as any,
      connection: null as any,
    },
    sessions: [] as any[],
    incomingIds: [] as string[],
    busy: false,
    leaving: false,
    joining: false,
    recovering: false,
    mediaActive: false,
    microphone: false,
  }
  const slots: any[] = [{ targetId: "account", value: state }, null, false]
  let cursor = 0
  const exports: any = {}
  const jsx = (type: any, props: any) => ({ type, props })
  runInNewContext(code, {
    exports,
    crypto,
    require(name: string) {
      if (name === "react")
        return {
          useCallback: (fn: any) => fn,
          useEffect() {},
          useState: () => {
            const i = cursor++
            return [
              slots[i],
              (value: any) => {
                slots[i] = value
              },
            ]
          },
        }
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx }
      if (name.endsWith("browser-audio")) return { BrowserCallAudio: class {} }
      if (name === "@/components/ui/button") return { Button: "Button" }
      throw Error(name)
    },
    window: {
      desktop: {
        accountData: {
          rtc: async (input: any) => {
            requests.push(input)
            return { ok: true, data: null }
          },
        },
      },
    },
  })
  const render = () => {
    cursor = 0
    const value = exports.usePrivateCall("account")
    const nodes: any[] = []
    function visit(node: any) {
      if (Array.isArray(node)) return node.forEach(visit)
      if (node && typeof node === "object") {
        nodes.push(node)
        visit(node.props?.children)
      }
    }
    visit(value.view)
    const buttons = nodes.filter((n) => n.type === "Button")
    return {
      ...value,
      buttons,
      button(label: string) {
        const found = buttons.find((n) => n.props.children === label)
        assert.ok(found, "missing call control: " + label)
        return found.props
      },
    }
  }
  return { state, render, requests }
}

test("an unconnected active private call joins the existing session", async () => {
  const f = fixture()
  f.render().button("加入通话").onClick()
  await Promise.resolve()
  assert.equal(f.requests.length, 1)
  assert.equal(f.requests[0].path, "/rtc/call/join")
  assert.equal(f.requests[0].targetId, "account")
  assert.equal(f.requests[0].body.sessionId, "existing")
})

test("resuming follows session permissions and never competes with local media or another device", () => {
  const f = fixture()
  for (const mode of ["ringing", "ended", "forbidden", "connected", "elsewhere"]) {
    f.state.selected.status = mode === "ringing" || mode === "ended" ? mode : "active"
    f.state.selected.allowed_actions = mode === "forbidden" ? ["leave"] : ["join", "leave"]
    f.state.mediaActive = mode === "connected"
    f.state.selected.lease = mode === "elsewhere" ? { connection_id: "other-device" } : null
    const view = f.render()
    assert.equal(
      view.buttons.some((b: any) => b.props.children === "加入通话"),
      false,
      mode,
    )
    if (mode === "elsewhere") view.button("接管通话")
  }
})

for (const pending of ["busy", "joining", "recovering"] as const)
  test(`hangup preempts ${pending} while duplicate join remains disabled`, async () => {
    const f = fixture()
    f.state[pending] = true
    const view = f.render()
    assert.equal(view.button("加入通话").disabled, true)
    assert.equal(view.button("挂断").disabled, false)
    view.button("挂断").onClick()
    await Promise.resolve()
    assert.equal(f.requests.at(-1).path, "/rtc/call/leave")
    f.state.leaving = true
    assert.equal(f.render().button("挂断").disabled, true)
  })
