import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(
  new URL("../src/features/rtc/private-call-page.tsx", import.meta.url),
  "utf8",
);
const code = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
function harness(textPrimary = "#191919") {
  const calls: string[] = [];
  const state = {
    busy: false,
    leaving: false,
    mediaActive: false,
    recovering: false,
    joining: false,
    microphone: false,
    error: "",
  };
  const controller = {
    userId: "me",
    getSnapshot: () => state,
    subscribe: () => () => {},
    accept: async () => {
      calls.push("accept");
    },
    reject: async () => {
      calls.push("reject");
    },
    toggleMicrophone: async () => {
      calls.push("microphone");
    },
    leave: async (end: boolean) => {
      calls.push("leave:" + end);
    },
    takeover: async () => {
      calls.push("takeover");
    },
    join: async (session: { id: string }) => {
      calls.push("join:" + session.id);
    },
    close: () => calls.push("close"),
  };
  const exports: any = {};
  const jsx = (type: any, props: any) => ({ type, props });
  runInNewContext(code, {
    exports,
    require(name: string) {
      if (name === "react/jsx-runtime")
        return { jsx, jsxs: jsx, Fragment: "Fragment" };
      if (name === "react")
        return {
          useState: (v: unknown) => [v, () => {}],
          useSyncExternalStore: (_: unknown, get: () => unknown) => get(),
        };
      if (name === "react-native") return { View: "View" };
      if (name.includes("mi-sans")) return { Text: "Text" };
      if (name === "@/xgui")
        return {
          XGUIButton: "Button",
          useXGUITheme: () => ({ colors: { textPrimary } }),
        };
      throw Error("unexpected dependency: " + name);
    },
  });
  const render = (props: Record<string, unknown> = {}) => {
    const tree = exports.PrivateCallPage({
      controller,
      media: {
        speaker: async () => {
          calls.push("speaker");
        },
      },
      session: {
        id: "call",
        kind: "call",
        status: "active",
        allowed_actions: [],
        members: [
          { user_id: "me", name: "Alice" },
          { user_id: "peer", name: "Bob" },
        ],
      },
      incoming: false,
      ...props,
    });
    const nodes: any[] = [];
    const visit = (node: any) => {
      if (Array.isArray(node)) return node.forEach(visit);
      if (node && typeof node === "object") {
        nodes.push(node);
        visit(node.props?.children);
      }
    };
    visit(tree);
    return {
      text: nodes.filter((n) => n.type === "Text").map((n) => n.props.children),
      textStyles: nodes
        .filter((n) => n.type === "Text")
        .map((n) => n.props.style),
      buttons: nodes.filter((n) => n.type === "Button"),
      button: (label: string) => {
        const node = nodes.find(
          (n) => n.type === "Button" && n.props.children === label,
        );
        assert.ok(node, "missing private call control: " + label);
        return node.props;
      },
    };
  };
  return { state, calls, render };
}

test("private call renders native incoming, connected and ended controls", async () => {
  const h = harness();
  let view = h.render({ incoming: true });
  assert.ok(view.text.includes("语音来电"));
  view.button("接听").onPress();
  view.button("拒绝").onPress();
  h.state.mediaActive = true;
  view = h.render();
  assert.ok(view.text.includes("已连接"));
  assert.ok(view.text.includes("Bob"));
  assert.equal(view.text.includes("Alice"), false);
  view.button("开启麦克风").onPress();
  view.button("开启免提").onPress();
  view.button("挂断").onPress();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(h.calls, [
    "accept",
    "reject",
    "microphone",
    "speaker",
    "leave:true",
  ]);
  assert.equal(JSON.stringify(view).includes("会议"), false);
  view = h.render({ session: { status: "ended", members: [] } });
  assert.ok(view.text.includes("通话已结束"));
  view.button("关闭").onPress();
  assert.equal(h.calls.at(-1), "close");
});

test("recovery, another device and compact presentation retain the call state", () => {
  const h = harness();
  h.state.recovering = true;
  h.state.mediaActive = true;
  let view = h.render();
  assert.ok(view.text.includes("正在重新连接…"));
  assert.equal(view.button("开启麦克风").disabled, true);
  assert.equal(
    view.button("挂断").disabled,
    false,
    "hangup can preempt a busy connection",
  );
  view = h.render({ mini: true });
  assert.equal(view.buttons.length, 0);
  assert.ok(view.text.includes("正在重新连接…"));
  view = h.render({
    session: {
      status: "active",
      members: [],
      lease: { connection_id: "elsewhere" },
    },
  });
  assert.ok(view.text.includes("通话在其他设备进行中"));
  view.button("接管通话").onPress();
});

test("an unconnected active call joins the selected session and retains hangup during pending work", async () => {
  const h = harness();
  const props = {
    session: {
      id: "existing",
      status: "active",
      allowed_actions: ["join", "leave"],
      members: [],
    },
  };
  let view = h.render(props);
  assert.ok(view.text.includes("通话未连接"));
  view.button("加入通话").onPress();
  await Promise.resolve();
  assert.deepEqual(h.calls, ["join:existing"]);
  for (const pending of ["busy", "joining", "recovering"] as const) {
    h.state[pending] = true;
    view = h.render(props);
    assert.equal(view.button("加入通话").disabled, true);
    assert.equal(view.button("挂断").disabled, false);
    view.button("挂断").onPress();
    h.state[pending] = false;
  }
  h.state.leaving = true;
  assert.equal(h.render(props).button("挂断").disabled, true);
  await Promise.resolve();
  assert.deepEqual(h.calls.slice(1), [
    "leave:true",
    "leave:true",
    "leave:true",
  ]);
});

test("joining is unavailable without permission, after hangup, during an incoming ring or on another device", () => {
  const h = harness();
  const session = {
    id: "existing",
    status: "active",
    allowed_actions: ["join"],
    members: [],
  };
  for (const props of [
    { session: { ...session, allowed_actions: [] } },
    { session: { ...session, status: "ringing" } },
    { session: { ...session, status: "ended" } },
    { session, incoming: true },
    { session: { ...session, lease: { connection_id: "other-device" } } },
  ]) {
    assert.equal(
      h.render(props).buttons.some((n) => n.props.children === "加入通话"),
      false,
    );
  }
  h.state.mediaActive = true;
  assert.equal(
    h.render({ session }).buttons.some((n) => n.props.children === "加入通话"),
    false,
  );
});

function luminance(hex: string) {
  const rgb = hex
    .replace("#", "")
    .match(/../g)!
    .map((channel) => {
      const value = parseInt(channel, 16) / 255;
      return value <= 0.04045
        ? value / 12.92
        : ((value + 0.055) / 1.055) ** 2.4;
    });
  return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
}

for (const textPrimary of ["#191919", "#f5f5f5"])
  test(`minimized names and statuses retain readable contrast with theme text ${textPrimary}`, () => {
    const h = harness(textPrimary);
    assert.ok(
      h.render().textStyles.every((style) => style.color === textPrimary),
    );
    const view = h.render({ mini: true });
    assert.ok(view.text.includes("Bob"));
    assert.equal(view.textStyles.length, 2);
    const surface = readFileSync(
      new URL(
        "../src/features/rtc/floating-meeting-surface.tsx",
        import.meta.url,
      ),
      "utf8",
    );
    const background = surface.match(
      /backgroundColor: mini \? "(#[0-9a-f]+)"/,
    )![1];
    for (const style of view.textStyles) {
      const a = luminance(style.color),
        b = luminance(background);
      assert.ok((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 4.5);
    }
  });
