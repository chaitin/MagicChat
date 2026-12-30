import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { documentDownloadFile } from "@/domain/document-download";

function fixture(
  metadata = {
    title: "会议说明",
    file_type: "docx",
    original_file_type: "docx",
  },
) {
  const downloads: any[] = [],
    shares: any[] = [],
    requests: string[] = [],
    requestTargets: unknown[] = [];
  let released = 0;
  let current = true,
    cleaned = false,
    switchDuringDownload = false,
    switchBeforeHandoff = false;
  class Directory {
    exists = true;
    constructor(..._args: unknown[]) {}
    create() {}
    delete() {
      cleaned = true;
    }
  }
  let latestFile: File;
  class File {
    uri: string;
    constructor(_directory: unknown, name?: string) {
      if (name === undefined) {
        this.uri = String(_directory);
        return;
      }
      assert.ok(
        Buffer.byteLength(name, "utf8") <= 255,
        "filename exceeds filesystem component limit",
      );
      this.uri = "file:///cache/" + name;
      latestFile = this;
    }
    create() {}
    write(_data: string, _options: unknown) {
      downloads[downloads.length - 1].file = this;
    }
    static async downloadFileAsync(url: string, file: File, options: unknown) {
      downloads.push({ url, file, options });
      if (switchDuringDownload) current = false;
      return file;
    }
  }
  const modules: Record<string, unknown> = {
    "expo-file-system": { Directory, File, Paths: { cache: "cache" } },
    "expo-file-system/legacy": {
      copyAsync: async ({ from, to }: { from: string; to: string }) => {
        assert.equal(from, "file:///native/download");
        assert.equal(to, latestFile.uri);
        downloads[downloads.length - 1].file = latestFile;
      },
    },
    "expo-sharing": {
      isAvailableAsync: async () => {
        if (switchBeforeHandoff) current = false;
        return true;
      },
      shareAsync: async (...args: unknown[]) => {
        shares.push(args);
      },
    },
    "@/data/auth/account-runtime-registry": {
      getAccountAuthRuntime: () => ({
        optionsFor: () => ({
          auth: async () => ({ token: "native-token" }),
          isCurrent: () => current,
        }),
      }),
    },
    "@/data/auth/account-store": { createAccountId: () => "account-a" },
    "@/data/protected-api-client": {
      createProtectedApiClient: (target: unknown) => {
        requestTargets.push(target);
        return {
          request: async (path: string) => {
            requests.push(path);
            return metadata;
          },
        };
      },
    },
    "@/domain/document-download": { documentDownloadFile },
  };
  const source = readFileSync(
    new URL("../src/data/documents/workspace-download.ts", import.meta.url),
    "utf8",
  );
  const code = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const exports: any = {};
  runInNewContext(code, {
    exports,
    URL,
    require: (name: string) => {
      assert.ok(name in modules, name);
      return modules[name];
    },
  });
  return {
    download: (target: { url: string }, raw: string, origin: string) =>
      exports.downloadWorkspaceFile(
        {
          target,
          capture: () => ({
            isCurrent: () => current,
            check: () => {
              if (!current) throw Error("账号已切换");
            },
            read: async (id: string) => {
              requestTargets.push(target);
              requests.push("/api/client/documents/" + id);
              return metadata;
            },
            download: async (id: string, original: boolean) => {
              downloads.push({
                url:
                  target.url +
                  "/api/client/documents/" +
                  id +
                  (original ? "/original" : "/download"),
                file: latestFile!,
                options: { headers: {} },
              });
              if (switchDuringDownload) current = false;
              return {
                uri: "file:///native/download",
                release: async () => {
                  released++;
                },
              };
            },
          }),
        },
        raw,
        origin,
      ),
    get released() {
      return released;
    },
    downloads,
    shares,
    requests,
    requestTargets,
    get cleaned() {
      return cleaned;
    },
    switchDuringDownload() {
      switchDuringDownload = true;
    },
    switchBeforeHandoff() {
      switchBeforeHandoff = true;
    },
  };
}
const target = {
  id: "server-a",
  url: "https://chat.example",
  userId: "user-a",
};
const id = "12345678-1234-1234-1234-123456789abc";

for (const [format, extension, mime] of [
  [
    "docx",
    "docx",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ],
  ["pdf", "pdf", "application/pdf"],
  ["md", "md", "text/markdown"],
  ["rich", "json", "application/json"],
  [
    "xlsx",
    "xlsx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ],
]) {
  test(`mobile directory download preserves ${format} filename and share MIME`, async () => {
    const f = fixture({
      title: "会议说明",
      file_type: format,
      original_file_type: format,
    });
    await f.download(
      target,
      `${target.url}/api/client/documents/${id}/download`,
      "https://docs.example",
    );
    assert.equal(
      f.downloads[0].file.uri,
      `file:///cache/会议说明.${extension}`,
    );
    assert.equal(f.downloads[0].options.headers.Authorization, undefined);
    assert.equal(f.shares[0][1].mimeType, mime);
    assert.equal(f.requests[0], `/api/client/documents/${id}`);
    assert.equal(f.cleaned, true);
  });
}
test("original download uses original format, while unsafe filename characters cannot escape cache", async () => {
  const f = fixture({
    title: "../../会议/说明",
    file_type: "rich",
    original_file_type: "docx",
  });
  await f.download(
    target,
    `${target.url}/api/client/documents/${id}/original`,
    "https://docs.example",
  );
  const filename = f.downloads[0].file.uri.slice("file:///cache/".length);
  assert.ok(filename.endsWith(".docx"));
  assert.equal(filename.includes("/"), false);
  assert.equal(filename.startsWith("."), false);
});

for (const title of [
  "中".repeat(84),
  "中".repeat(300),
  "😀".repeat(100),
  "会议😀notes".repeat(100),
  "a".repeat(500),
  "中".repeat(90) + ".docx",
]) {
  test(`download filename respects UTF-8 byte limit (${Buffer.byteLength(title)} bytes)`, () => {
    const { name } = documentDownloadFile(title, "docx");
    assert.ok(Buffer.byteLength(name, "utf8") <= 255);
    assert.ok(name.endsWith(".docx"));
    assert.equal(
      Buffer.from(name, "utf8").toString("utf8"),
      name,
      "truncation split a Unicode code point",
    );
    assert.equal(name.endsWith(".docx.docx"), false);
  });
}

test("long Chinese document title downloads and shares with the original format", async () => {
  const f = fixture({
    title: "会".repeat(84),
    file_type: "docx",
    original_file_type: "docx",
  });
  await f.download(
    target,
    `${target.url}/api/client/documents/${id}/download`,
    "https://docs.example",
  );
  const name = f.downloads[0].file.uri.slice("file:///cache/".length);
  assert.equal(Buffer.byteLength(name), 254);
  assert.ok(name.endsWith(".docx"));
  assert.equal(
    f.shares[0][1].UTI,
    "org.openxmlformats.wordprocessingml.document",
  );
});
test("API downloads keep metadata and authentication when editor shares the application origin", async () => {
  const f = fixture();
  await f.download(
    target,
    `${target.url}/api/client/documents/${id}/download`,
    target.url,
  );
  assert.equal(f.downloads[0].options.headers.Authorization, undefined);
  assert.ok(f.shares[0][0].endsWith(".docx"));
});
test("provider cache downloads receive no native credential and retain output format", async () => {
  const f = fixture();
  await f.download(
    target,
    "https://docs.example/cache/files/key/output.pdf",
    "https://docs.example",
  );
  assert.equal(Object.keys(f.downloads[0].options.headers).length, 0);
  assert.equal(f.shares[0][1].mimeType, "application/pdf");
});

for (const hostname of ["localhost", "127.0.0.1"]) {
  for (const protocol of ["http:", "https:"]) {
    for (const action of ["download", "original"]) {
      test(`${hostname} ${protocol} ${action} pins credentials to the immutable session port`, async () => {
        const localTarget = {
          ...target,
          url: `${protocol}//${hostname}:20080`,
        };
        const path = `/api/client/documents/${id}/${action}?format=docx`;
        const f = fixture();
        // A malicious editor can link to an unrelated local service. Only the
        // document path may be reused; the supplied scheme and port cannot be.
        await f.download(
          localTarget,
          `http://${hostname}:39999${path}`,
          `http://${hostname}:18084`,
        );
        assert.equal(f.downloads.length, 1);
        assert.equal(f.downloads[0].url, localTarget.url + path.split("?")[0]);
        assert.equal(new URL(f.downloads[0].url).origin, localTarget.url);
        assert.equal(f.downloads[0].options.headers.Authorization, undefined);
        assert.deepEqual(f.requestTargets, [localTarget]);
        assert.equal(f.requests[0], `/api/client/documents/${id}`);
        assert.equal(f.shares.length, 1);
        assert.equal(f.cleaned, true);
      });
    }
  }
  test(`${hostname} editor cache exports stay on the editor origin without credentials`, async () => {
    const localTarget = { ...target, url: `http://${hostname}:20080` };
    const editorOrigin = `http://${hostname}:18084`;
    const url = editorOrigin + "/cache/files/key/output.pdf";
    const f = fixture();
    await f.download(localTarget, url, editorOrigin);
    assert.equal(f.downloads[0].url, url);
    assert.equal(Object.keys(f.downloads[0].options.headers).length, 0);
    assert.equal(f.requests.length, 0);
  });
}

test("foreign API origins and URL credentials are rejected before requesting document metadata or downloading", async () => {
  for (const raw of [
    `https://attacker.example/api/client/documents/${id}/download`,
    `https://user:password@chat.example/api/client/documents/${id}/download`,
    `http://chat.example/api/client/documents/${id}/download`,
  ]) {
    const f = fixture();
    await assert.rejects(
      f.download(target, raw, "https://docs.example"),
      /下载地址无效/,
    );
    assert.equal(f.requests.length, 0);
    assert.equal(f.downloads.length, 0);
    assert.equal(f.shares.length, 0);
  }
});
test("account switch during download prevents sharing and cleans the private export", async () => {
  const f = fixture();
  f.switchDuringDownload();
  await assert.rejects(
    f.download(
      target,
      `${target.url}/api/client/documents/${id}/download`,
      "https://docs.example",
    ),
    /账号已切换/,
  );
  assert.equal(f.shares.length, 0);
  assert.equal(f.cleaned, true);
  assert.equal(f.released, 1);
});

test("an account switch while checking the native file panel also cancels the export", async () => {
  const f = fixture({
    title: "Markdown",
    file_type: "md",
    original_file_type: "md",
  });
  f.switchBeforeHandoff();
  await assert.rejects(
    f.download(
      target,
      target.url + "/api/client/documents/" + id + "/download",
      "https://docs.example",
    ),
    /账号已切换/,
  );
  assert.equal(f.shares.length, 0);
  assert.equal(f.cleaned, true);
});
