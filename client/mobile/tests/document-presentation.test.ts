import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { documentPresentationScript } from "@/data/documents/presentation";

function fixture(path: string, initial: string, waitForPaint = true) {
  const messages: unknown[] = [];
  const frames: Array<() => void> = [];
  const location = new URL(path, "https://docs.example");
  const window = {
    addEventListener() {},
    removeEventListener() {},
    ReactNativeWebView: {
      postMessage: (value: string) => messages.push(JSON.parse(value)),
    },
  };
  const body = { innerText: initial, querySelector: () => false };
  let check: (() => void) | undefined;
  runInNewContext(
    documentPresentationScript(location.origin, path, "test", waitForPaint),
    {
      location,
      window,
      top: window,
      requestAnimationFrame: (fn: () => void) => frames.push(fn),
      document: { body },
      MutationObserver: class {
        constructor(callback: () => void) {
          check = callback;
        }
        observe() {}
        disconnect() {
          check = undefined;
        }
      },
    },
  );
  return {
    messages,
    location,
    paint() {
      frames.shift()?.();
      frames.shift()?.();
    },
    render(text: string, editor = false) {
      body.innerText = text;
      body.querySelector = () => editor;
      check?.();
    },
  };
}

test("导航完成后仍遮住提供方的空壳和加载动画，只交接一次", () => {
  const f = fixture("/studio/docs/test", "");
  f.render("正在打开文档…");
  f.render("菜单");
  f.paint();
  assert.equal(f.messages.length, 0);
  f.render("正在打开文档…", true);
  assert.equal(f.messages.length, 0);
  f.paint();
  f.render("正文", true);
  assert.deepEqual(f.messages, [
    { type: "document-present", bridgeId: "test", page: f.location.href },
  ]);
});

test("列表加载中不交接，空列表及错误页可以正常展示", () => {
  const f = fixture("/studio/", "首页\n最近\n正在加载文档...");
  f.render("首页\n名称 创建人 最近打开\n正在加载文件…");
  f.paint();
  assert.equal(f.messages.length, 0);
  f.render("首页\n暂无文档");
  f.paint();
  assert.equal(f.messages.length, 1);
  const denied = fixture("/studio/docs/test", "暂无访问权限");
  denied.paint();
  assert.equal(denied.messages.length, 1);
});

test("Android 遮挡期间无绘制帧，编辑器就绪后也能立即交接", () => {
  const f = fixture("/studio/docs/test", "正在打开文档…", false);
  f.render("菜单");
  assert.equal(f.messages.length, 0);
  f.render("正文", true);
  assert.equal(f.messages.length, 1);
  f.paint();
  assert.equal(f.messages.length, 1);
});

test("文档名称包含等待文案时不阻塞列表", () => {
  const f = fixture("/studio/", "首页\n正在加载文件的处理方案");
  f.paint();
  assert.equal(f.messages.length, 1);
});

test("旧页面的延迟渲染不能揭开新文档", () => {
  const f = fixture("/studio/", "首页");
  f.location.pathname = "/studio/docs/next";
  f.render("正文", true);
  f.paint();
  assert.equal(f.messages.length, 0);
});
