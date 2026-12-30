import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";
import { documentDownloadFile } from "@/domain/document-download";
import {
  DOCUMENT_EXPORT_CHUNK_BYTES,
  DOCUMENT_EXPORT_MAX_BYTES,
} from "../../shared/document-file-export.ts";

const target = { id: "server", url: "https://chat.example", userId: "user" };
const documentId = "12345678-1234-1234-1234-123456789abc";
const context = { documentId, documentType: "document" };

function fixture(metadataType = "rich") {
  let current = true,
    busy = false,
    deleted = false;
  const files: any[] = [],
    shares: any[] = [],
    requests: string[] = [];
  class Directory {
    exists = true;
    create() {}
    delete() {
      this.exists = false;
      deleted = true;
    }
  }
  class File {
    uri: string;
    bytes = Buffer.alloc(0);
    create() {}
    constructor(_directory: unknown, name: string) {
      this.uri = "file:///cache/" + name;
      files.push(this);
    }
    write(data: string, options: { encoding: string; append: boolean }) {
      assert.equal(options.encoding, "base64");
      const bytes = Buffer.from(data, "base64");
      this.bytes = options.append ? Buffer.concat([this.bytes, bytes]) : bytes;
    }
  }
  const modules: Record<string, unknown> = {
    "@/adapters/sdk/document-session": {
      documentSession: (value: unknown) => {
        assert.equal(value, target);
        return {
          isCurrent: () => current,
          read: async (id: string) => {
            requests.push("/api/client/documents/" + id);
            return { file_type: metadataType };
          },
        };
      },
    },
    "expo-file-system": { Directory, File, Paths: { cache: "cache" } },
    "expo-sharing": {
      isAvailableAsync: async () => true,
      shareAsync: async (...args: unknown[]) => {
        shares.push(args);
      },
    },
    "@/data/auth/account-runtime-registry": {
      getAccountAuthRuntime: () => ({
        optionsFor: (value: unknown) => {
          assert.equal(value, target);
          return {
            auth: async () => ({ token: "private-native-token" }),
            isCurrent: () => current,
          };
        },
      }),
    },
    "@/data/auth/account-store": { createAccountId: () => "account" },
    "@/data/protected-api-client": {
      createProtectedApiClient: () => ({
        request: async (path: string) => {
          requests.push(path);
          return { file_type: metadataType };
        },
      }),
    },
    "@/domain/document-download": { documentDownloadFile },
    "../../../../shared/document-file-export": {
      DOCUMENT_EXPORT_CHUNK_BYTES,
      DOCUMENT_EXPORT_MAX_BYTES,
    },
  };
  const code = ts.transpileModule(
    readFileSync(
      new URL("../src/data/documents/file-export.ts", import.meta.url),
      "utf8",
    ),
    {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
      },
    },
  ).outputText;
  const exports: any = {};
  runInNewContext(code, {
    exports,
    setTimeout,
    clearTimeout,
    require: (name: string) => {
      assert.ok(name in modules, name);
      return modules[name];
    },
  });
  const receiver = new exports.DocumentExportReceiver(
    {
      target,
      capture: () => ({
        isCurrent: () => current,
        read: async (id: string) => {
          requests.push("/api/client/documents/" + id);
          return { file_type: metadataType };
        },
      }),
    },
    () => busy,
    (value: boolean) => {
      busy = value;
    },
  );
  const send = (message: Record<string, unknown>, ctx: unknown = context) =>
    receiver.receive(
      { type: "document-file-export", id: "export-1", documentId, ...message },
      ctx,
    );
  return {
    receiver,
    send,
    files,
    shares,
    requests,
    switchAccount: () => {
      current = false;
    },
    get deleted() {
      return deleted;
    },
    get busy() {
      return busy;
    },
  };
}

test("rich Word exports preserve generated DOCX bytes across chunk boundaries and use Word filename/MIME", async () => {
  const f = fixture();
  assert.equal(
    await f.send({ phase: "chunk", index: 0, base64: "UEsDBAAAAAA=" }),
    false,
  );
  const bytes = Buffer.concat([
    Buffer.from([80, 75, 3, 4]),
    Buffer.from("中文与emoji😀\0".repeat(6000)),
  ]);
  try {
    await f.send({
      phase: "start",
      name: "../会议纪要.docx",
      size: bytes.length,
    });
    const tasks: Promise<void>[] = [];
    for (
      let offset = 0, index = 0;
      offset < bytes.length;
      offset += DOCUMENT_EXPORT_CHUNK_BYTES, index++
    )
      tasks.push(
        f.send({
          phase: "chunk",
          index,
          base64: bytes
            .subarray(offset, offset + DOCUMENT_EXPORT_CHUNK_BYTES)
            .toString("base64"),
        }),
      );
    tasks.push(f.send({ phase: "end" }));
    await Promise.all(tasks);
    assert.deepEqual(f.files[0].bytes, bytes);
    assert.ok(f.files[0].uri.endsWith(".docx"));
    assert.equal(f.files[0].uri.includes("../"), false);
    assert.equal(f.shares.length, 1);
    assert.equal(
      f.shares[0][1].mimeType,
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
    assert.equal(
      f.shares[0][1].UTI,
      "org.openxmlformats.wordprocessingml.document",
    );
    assert.deepEqual(f.requests, ["/api/client/documents/" + documentId]);
    assert.equal(f.deleted, true);
    assert.equal(f.busy, false);
  } finally {
    f.receiver.close();
  }
});

test("account changes or incomplete Word transfers never reach the file panel and clean their cache", async () => {
  for (const cause of ["account", "missing", "sequence", "format"] as const) {
    const f = fixture();
    try {
      await f.send({ phase: "start", name: "document.docx", size: 8 });
      if (cause === "account") f.switchAccount();
      const message =
        cause === "missing"
          ? { phase: "end" }
          : {
              phase: "chunk",
              index: cause === "sequence" ? 1 : 0,
              base64: Buffer.from(
                cause === "format" ? "not-docx" : "PK\u0003\u0004data",
              ).toString("base64"),
            };
      await assert.rejects(f.send(message));
      assert.equal(f.shares.length, 0);
      assert.equal(f.deleted, true);
      await f.send({ phase: "end" }); // A cancelled stream stays cancelled.
      assert.equal(f.shares.length, 0);
    } finally {
      f.receiver.close();
    }
  }
});

test("Markdown contexts, stale document types, oversized files and unmounted receivers are rejected", async () => {
  for (const type of ["rich", "md"]) {
    const f = fixture(type);
    try {
      if (type === "rich") {
        await assert.rejects(
          f.send({
            phase: "start",
            name: "doc.docx",
            size: DOCUMENT_EXPORT_MAX_BYTES + 1,
          }),
        );
        await assert.rejects(
          f.send(
            { phase: "start", id: "export-2", name: "doc.docx", size: 8 },
            { documentId, documentType: "markdown" },
          ),
        );
      } else {
        await assert.rejects(
          f.send({ phase: "start", name: "doc.docx", size: 8 }),
        );
      }
      assert.equal(f.files.length, 0);
      f.receiver.close();
      assert.equal(
        await f.send({ phase: "start", name: "doc.docx", size: 8 }),
        false,
      );
      assert.equal(f.files.length, 0);
    } finally {
      f.receiver.close();
    }
  }
});

test("Markdown exports consume provider bytes with text MIME and allow empty documents", async () => {
  for (const bytes of [
    Buffer.from("# 中文😀\nactual editor text"),
    Buffer.alloc(0),
  ]) {
    const f = fixture("md");
    const ctx = { documentId, documentType: "markdown" };
    try {
      assert.equal(
        await f.send(
          { phase: "start", name: "notes.md", size: bytes.length },
          ctx,
        ),
        true,
      );
      if (bytes.length)
        assert.equal(
          await f.send(
            { phase: "chunk", index: 0, base64: bytes.toString("base64") },
            ctx,
          ),
          true,
        );
      assert.equal(await f.send({ phase: "end" }, ctx), true);
      assert.deepEqual(f.files[0].bytes, bytes);
      assert.ok(f.shares[0][0].endsWith(".md"));
      assert.equal(f.shares[0][1].mimeType, "text/markdown");
    } finally {
      f.receiver.close();
    }
  }
});

test("standalone exports validate bytes and the account without querying a legacy MagicChat document", async () => {
  for (const documentType of ["document", "markdown"]) {
    const f = fixture();
    const ctx = { documentId, documentType, standalone: true };
    const bytes =
      documentType === "document"
        ? Buffer.from([80, 75, 3, 4, 0])
        : Buffer.from("# 独立文档");
    try {
      await f.send(
        {
          phase: "start",
          name: documentType === "document" ? "test.docx" : "test.md",
          size: bytes.length,
        },
        ctx,
      );
      await f.send(
        { phase: "chunk", index: 0, base64: bytes.toString("base64") },
        ctx,
      );
      await f.send({ phase: "end" }, ctx);
      assert.equal(f.requests.length, 0);
      assert.deepEqual(f.files[0].bytes, bytes);
      assert.equal(f.shares.length, 1);
    } finally {
      f.receiver.close();
    }
  }
});

test("leaving a provider page resets a queued export before it can create or share a file", async () => {
  const f = fixture();
  try {
    const ctx = { documentId, documentType: "document", standalone: true };
    const pending = f.send({ phase: "start", name: "test.docx", size: 5 }, ctx);
    f.receiver.reset();
    assert.equal(await pending, false);
    assert.equal(f.files.length, 0);
    assert.equal(f.shares.length, 0);
  } finally {
    f.receiver.close();
  }
});
