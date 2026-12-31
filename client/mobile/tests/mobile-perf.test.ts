import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { createMobileStartupTracer } from "../src/diagnostics/mobile-startup.ts";

const source = readFileSync(
  new URL("../src/diagnostics/mobile-perf.ts", import.meta.url),
  "utf8",
);
const code = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText;

function fixture(enabled = true) {
  let clock = 0;
  let change = (_state: string) => {};
  let tick = () => {};
  const lines: string[] = [];
  const now = () => clock;
  const log = (line: string) => lines.push(line);
  const api = {} as typeof import("../src/diagnostics/mobile-perf");
  runInNewContext(code, {
    exports: api,
    performance: { now },
    process: { env: { EXPO_PUBLIC_MOBILE_PERF: enabled ? "1" : "0" } },
    setInterval(fn: () => void) {
      tick = fn;
    },
    clearInterval() {},
    console: { info: log },
    require(name: string) {
      if (name.startsWith("@hugeicons/core-free-icons/"))
        return { default: name };
      if (name === "react-native")
        return {
          AppState: {
            currentState: "active",
            addEventListener(_event: string, fn: typeof change) {
              change = fn;
              return { remove() {} };
            },
          },
        };
      if (name === "./mobile-memory") return { reportMemory() {} };
      if (name === "./mobile-startup")
        return {
          traceMobileStartup: createMobileStartupTracer({ enabled, now, log }),
        };
      throw Error(name);
    },
  });
  const stop = api.startMobilePerfMonitoring();
  return {
    api,
    stop,
    lines,
    advance(ms: number) {
      clock += ms;
      tick();
    },
    background() {
      change("background");
      change("active");
    },
  };
}

test("会话从按下开始，只有本账号已确认的跳转结算一次，不记录原始标识", () => {
  const { api, lines, advance, stop } = fixture();
  const target = {
    id: "private-server",
    url: "https://private.test",
    userId: "private-account",
  };
  api.recordConversationPressIn(target, "private-chat");
  advance(13);
  api.recordConversationReady(target, "private-chat");
  api.recordConversationNavigation(target, "private-chat");
  api.recordConversationReady({ ...target, userId: "other" }, "private-chat");
  assert.equal(lines.length, 0);
  advance(26);
  api.recordConversationReady(target, "private-chat", 40);
  api.recordConversationReady(target, "private-chat", 40);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /"elapsedMs":39,"count":40/);
  advance(10000);
  assert.match(lines[1], /conversation.open_to_ready_ms:n=1/);
  assert.doesNotMatch(lines.join(""), /private|other/);
  stop();
});

test("分页只数游标之后新增的旧消息，排除并发新消息、话题来源、串页和后台等待", () => {
  const { api, lines, advance, background, stop } = fixture();
  const rows = [
    { id: "new" },
    { id: "anchor" },
    { id: "older" },
    { id: "source", virtualType: "topic_source" },
  ];
  const finish = api.startHistoryTiming("private", 5, "anchor")!;
  advance(19);
  finish("different", 3, rows);
  finish("private", 5, rows);
  finish("private", 3, rows);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /"elapsedMs":19,"count":1/);
  const next = api.startHistoryTiming("private", 3, "anchor")!;
  background();
  next("private", 1, rows);
  assert.equal(lines.length, 1);
  stop();
});

test("重连从首次断开到就绪，再计首个成功同步；重复事件、手动离线和跨后台不计", () => {
  const { api, lines, advance, background, stop } = fixture();
  const event = api.createRecoveryTiming()!;
  event("ready");
  event("sync");
  event("lost");
  advance(25);
  event("lost");
  advance(15);
  event("ready");
  advance(10);
  event("sync");
  event("sync");
  event("lost");
  event("reset");
  event("ready");
  event("lost");
  background();
  event("ready");
  event("sync");
  assert.equal(lines.length, 2);
  assert.match(lines[0], /"elapsedMs":40/);
  assert.match(lines[1], /"elapsedMs":10/);
  stop();
});

test("独立内存诊断只保留数字，重复清理不能导致负数，缺少 JS 堆接口时仍能报告持有量", () => {
  const src = readFileSync(
    new URL("../src/diagnostics/mobile-memory.ts", import.meta.url),
    "utf8",
  );
  const js = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  for (const [perf, sdk] of [
    ["1", "1"],
    ["1", "0"],
    ["0", "1"],
  ]) {
    const api = {} as typeof import("../src/diagnostics/mobile-memory");
    const lines: string[] = [];
    const memory = {
      usedJSHeapSize: 1048576,
      totalJSHeapSize: 2097152,
      private: "private-content",
    };
    const runtime: { memory?: typeof memory } = { memory };
    runInNewContext(js, {
      exports: api,
      performance: runtime,
      process: {
        env: { EXPO_PUBLIC_MOBILE_PERF: perf, EXPO_PUBLIC_SDK_CANDIDATE: sdk },
      },
      console: { info: (line: string) => lines.push(line) },
    });
    const release = api.trackResource("historyRows", 960);
    api.reportMemory();
    release?.();
    release?.();
    delete runtime.memory;
    api.reportMemory();
    if (sdk !== "1" || perf !== "1") {
      assert.equal(lines.length, 0);
      continue;
    }
    assert.equal(lines.length, 2);
    assert.doesNotMatch(lines.join(""), /private/);
    const [entered, returned] = lines.map((line) =>
      JSON.parse(line.slice("[mobile-memory] ".length)),
    );
    assert.equal(entered.historyRows, 960);
    assert.equal(entered.jsUsedKiB, 1024);
    assert.equal(returned.historyRows, 0);
    assert.equal(returned.jsUsedKiB, undefined);
  }
});

test("常规包关闭诊断后不启动测量，不改变计算返回值", () => {
  const { api, lines, advance, stop } = fixture(false);
  assert.equal(api.startHistoryTiming("a", 11, "b"), undefined);
  assert.equal(api.createRecoveryTiming(), undefined);
  assert.equal(
    api.measureMobilePerf("test", () => 17),
    17,
  );
  advance(20000);
  assert.deepEqual(lines, []);
  stop();
});
