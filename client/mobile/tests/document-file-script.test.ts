import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import {
  documentBlobExportScript,
  DOCUMENT_EXPORT_CHUNK_BYTES,
} from "../../shared/document-file-export.ts";

function fixture(autoConfirm = true, format = "doc", standalone = false) {
  const posts: { data: any; origin: string }[] = [];
  let message: (event: any) => void = () => {};
  let nativeAck: (event: any) => void = () => {};
  let clicked = 0,
    serial = 0;
  class TestURL extends URL {
    static createObjectURL(_blob: Blob) {
      return "blob:https://docs.example/" + ++serial;
    }
    static revokeObjectURL(_url: string) {}
  }
  class Element {
    closest() {
      return this;
    }
  }
  class Anchor extends Element {
    href = "";
    download = "";
    click() {
      clicked++;
    }
  }
  class Reader {
    result = "";
    onload = () => {};
    onerror = () => {};
    readAsDataURL(blob: Blob) {
      void blob.arrayBuffer().then((bytes) => {
        this.result =
          "data:application/octet-stream;base64," +
          Buffer.from(bytes).toString("base64");
        this.onload();
      });
    }
  }
  const parent = {
    postMessage(data: any, origin: string) {
      posts.push({ data, origin });
      if (
        autoConfirm &&
        data.type === "magicchat-file-export" &&
        ["start", "chunk"].includes(data.phase)
      )
        queueMicrotask(() =>
          message({
            source: parent,
            origin: "https://chat.example",
            data: {
              type: "magicchat-file-export-ack",
              id: data.id,
              index: data.phase === "start" ? -1 : data.index,
              ok: true,
            },
          }),
        );
      if (data.type === "magicchat-file-export-ready")
        message({
          source: parent,
          origin: "https://chat.example",
          data: { type: "magicchat-file-export-config" },
        });
    },
  };
  const window = {
    ...(standalone
      ? {
          ReactNativeWebView: {
            postMessage(raw: string) {
              const data = JSON.parse(raw);
              posts.push({ data, origin: "native" });
              if (autoConfirm && ["start", "chunk"].includes(data.phase))
                queueMicrotask(() =>
                  nativeAck({
                    detail: {
                      id: data.id,
                      index: data.phase === "start" ? -1 : data.index,
                      ok: true,
                    },
                  }),
                );
            },
          },
        }
      : {}),
    addEventListener(type: string, handler: typeof message) {
      if (type === "magicchat-native-file-export-ack") nativeAck = handler;
      else message = handler;
    },
  };
  const standalonePath = "/studio/docs/" + "a".repeat(32);
  runInNewContext(
    documentBlobExportScript("https://docs.example", "https://chat.example"),
    {
      window,
      parent: standalone ? window : parent,
      location: {
        origin: "https://docs.example",
        pathname: standalone ? standalonePath : "/studio/",
        href:
          "https://docs.example" +
          (standalone ? standalonePath : "/studio/?" + format + "=remote-id"),
      },
      URL: TestURL,
      Blob,
      Element,
      HTMLAnchorElement: Anchor,
      FileReader: Reader,
      document: { addEventListener() {} },
      setTimeout,
      clearTimeout,
    },
  );
  return {
    posts,
    Anchor,
    TestURL,
    get clicked() {
      return clicked;
    },
    acknowledge(data: any, origin = "https://chat.example") {
      message({
        source: parent,
        origin,
        data: { type: "magicchat-file-export-ack", ...data },
      });
    },
  };
}

test("provider-side Word bridge retains the generated Blob after revocation and sends bounded chunks to its trusted parent", async () => {
  const f = fixture();
  const { posts, Anchor, TestURL } = f;
  const bytes = Buffer.concat([
    Buffer.from([80, 75, 3, 4]),
    Buffer.from("中文😀".repeat(15000)),
  ]);
  const anchor = new Anchor();
  anchor.href = TestURL.createObjectURL(new Blob([bytes]));
  anchor.download = "会议纪要.docx";
  anchor.click();
  TestURL.revokeObjectURL(anchor.href);
  for (
    let attempt = 0;
    attempt < 100 && !posts.some((p) => p.data.phase === "end");
    attempt++
  )
    await new Promise((resolve) => setImmediate(resolve));
  const payload = posts.filter((p) => p.data.type === "magicchat-file-export");
  assert.equal(payload.at(-1)?.data.phase, "end");
  assert.ok(payload.every((p) => p.origin === "https://chat.example"));
  assert.equal(payload[0].data.name, "会议纪要.docx");
  const chunks = payload.filter((p) => p.data.phase === "chunk");
  assert.equal(
    chunks.length,
    Math.ceil(bytes.length / DOCUMENT_EXPORT_CHUNK_BYTES),
  );
  assert.ok(chunks.every((p) => p.data.base64.length <= 65536));
  assert.deepEqual(
    Buffer.concat(chunks.map((p) => Buffer.from(p.data.base64, "base64"))),
    bytes,
  );
  assert.equal(f.clicked, 0);
  const markdown = new Anchor();
  markdown.href = "blob:https://docs.example/markdown";
  markdown.download = "notes.md";
  markdown.click();
  assert.equal(f.clicked, 1);
});

const settle = async () => {
  for (let i = 0; i < 10; i++)
    await new Promise((resolve) => setImmediate(resolve));
};
test("Word bridge waits for native start and each chunk acknowledgement and rejects mismatched acknowledgements", async () => {
  const f = fixture(false);
  const anchor = new f.Anchor();
  anchor.href = f.TestURL.createObjectURL(
    new Blob([Buffer.alloc(DOCUMENT_EXPORT_CHUNK_BYTES * 2 + 4)]),
  );
  anchor.download = "large.docx";
  anchor.click();
  await settle();
  const messages = () =>
    f.posts
      .filter((p) => p.data.type === "magicchat-file-export")
      .map((p) => p.data);
  const id = messages()[0].id;
  assert.deepEqual(
    messages().map((m) => m.phase),
    ["start"],
  );
  f.acknowledge({ id, index: -1, ok: true }, "https://attacker.example");
  f.acknowledge({ id: "other", index: -1, ok: true });
  await settle();
  assert.equal(messages().length, 1);
  f.acknowledge({ id, index: -1, ok: true });
  await settle();
  assert.deepEqual(
    messages().map((m) => m.phase),
    ["start", "chunk"],
  );
  f.acknowledge({ id, index: 1, ok: true });
  await settle();
  assert.equal(messages().length, 2);
  f.acknowledge({ id, index: 0, ok: true });
  await settle();
  assert.equal(messages().filter((m) => m.phase === "chunk").length, 2);
  f.acknowledge({ id, index: 1, ok: false });
  await settle();
  assert.equal(messages().at(-1).phase, "error");
  assert.equal(
    messages().some((m) => m.phase === "end"),
    false,
  );
});

test("provider Markdown export transfers exact generated UTF-8 bytes", async () => {
  const f = fixture(true, "md");
  const text = "# 中文😀\n未保存的预览正文";
  const anchor = new f.Anchor();
  anchor.href = f.TestURL.createObjectURL(new Blob([text]));
  anchor.download = "notes.md";
  anchor.click();
  for (let i = 0; i < 100 && !f.posts.some((p) => p.data.phase === "end"); i++)
    await new Promise((resolve) => setImmediate(resolve));
  const chunks = f.posts.filter((p) => p.data.phase === "chunk");
  assert.equal(
    Buffer.concat(
      chunks.map((p) => Buffer.from(p.data.base64, "base64")),
    ).toString("utf8"),
    text,
  );
  assert.equal(f.posts.at(-1)?.data.phase, "end");
  assert.equal(f.clicked, 0);
});

test("standalone provider exports Markdown and DOCX directly to the native bridge", async () => {
  for (const extension of ["md", "docx"]) {
    const f = fixture(true, "doc", true);
    const bytes =
      extension === "md"
        ? Buffer.from("# 中文")
        : Buffer.from([80, 75, 3, 4, 0]);
    const anchor = new f.Anchor();
    anchor.href = f.TestURL.createObjectURL(new Blob([bytes]));
    anchor.download = "test." + extension;
    anchor.click();
    await settle();
    assert.deepEqual(
      f.posts.map((x) => x.data.phase),
      ["start", "chunk", "end"],
    );
    const start = f.posts[0].data;
    assert.equal(start.documentId, "a".repeat(32));
    assert.equal(start.standalone, true);
    assert.equal(
      start.documentType,
      extension === "md" ? "markdown" : "document",
    );
    assert.deepEqual(Buffer.from(f.posts[1].data.base64, "base64"), bytes);
    assert.equal(f.clicked, 0);
  }
});
