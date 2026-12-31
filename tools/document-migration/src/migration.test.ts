import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  writeFile,
  rm,
  open,
  mkdir,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import test from "node:test";
import * as Y from "yjs";
import MarkdownIt from "markdown-it";
import type { RichNode } from "./docx-converter.js";
import { markdownStructure } from "./markdown-equivalence.js";
import { richSnapshotMarkdown } from "./rich-markdown.js";
import { rewriteDocumentReferences, resourceIDs } from "./references.js";
import {
  AdminClient,
  checkPackage,
  digest,
  exportPackage,
  loadPackage,
  stagePackage,
  validateSource,
  verifyStaged,
  withPackageLock,
  type Source,
} from "./migration.js";

function source(): Source {
  const owner = randomUUID(),
    creator = randomUUID();
  const shared = randomUUID(),
    personal = randomUUID(),
    folder = randomUUID();
  return {
    version: 1,
    instance: randomUUID(),
    evidence: { revision: 1 },
    projects: [
      {
        id: shared,
        title: "项目",
        owner_sub: owner,
        personal: false,
        groups: [randomUUID()],
      },
      {
        id: personal,
        title: "我的空间",
        owner_sub: owner,
        personal: true,
        groups: [],
      },
    ],
    documents: [
      {
        id: folder,
        project_id: shared,
        parent_id: null,
        kind: "folder",
        title: "子目录",
        creator_sub: creator,
        document_type: "",
        engine: "",
        blockers: [],
      },
      {
        id: randomUUID(),
        project_id: shared,
        parent_id: folder,
        kind: "document",
        title: "正文",
        creator_sub: creator,
        document_type: "markdown",
        engine: "",
        markdown: "# 正文\n\n  空白 😀\n",
        blockers: [],
      },
      {
        id: randomUUID(),
        project_id: personal,
        parent_id: null,
        kind: "document",
        title: "个人",
        creator_sub: owner,
        document_type: "markdown",
        engine: "",
        markdown: "个人正文",
        blockers: [],
      },
    ],
  };
}
async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const directory = await mkdtemp(join(tmpdir(), "migration-package-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return join(directory, "package");
}

test("export decodes a real Yjs snapshot and detects artifact/source tampering", async (t) => {
  const root = await fixture(t),
    input = source();
  const d = input.documents[1]!;
  const y = new Y.Doc();
  y.getText("markdown").insert(0, "# 快照\n");
  const bytes = Y.encodeStateAsUpdate(y);
  y.destroy();
  delete d.markdown;
  d.state = Buffer.from(bytes).toString("base64");
  d.source_state_sha256 = digest(bytes);
  d.engine = "yjs";
  await exportPackage(input, root);
  assert.deepEqual(await checkPackage(root), []);
  const manifest = await loadPackage(root);
  assert.equal(
    await readFile(join(root, manifest.documents[1]!.artifact!), "utf8"),
    "# 快照\n",
  );
  await assert.rejects(exportPackage(input, root));
  await writeFile(join(root, manifest.documents[1]!.artifact!), "changed");
  await assert.rejects(loadPackage(root), /checksum/);
});

test("CLI rejects oversized source files before decoding or creating a package", async (t) => {
  const root = await fixture(t),
    input = source();
  const current = join(root, "source.json");
  await exportPackage(input, root);
  const file = await open(current, "w");
  // Sparse disk data reproduces the encoded size of a 400 MiB attachment.
  await file.truncate(Math.ceil((400 * 1024 * 1024) / 3) * 4);
  await file.close();
  const { client, methods } = await adminFixture(t, input);
  for (const command of [
    "resource-ids",
    "image-ids",
    "export",
    "check",
    "verify",
    "import-check",
    "import",
    "finalize-check",
  ]) {
    const output = command === "export" ? join(root, "new-package") : root;
    const result = await runFaultCLI([
      command,
      "--package",
      output,
      "--source",
      current,
      "--admin-url",
      client.base,
    ]).done;
    assert.notEqual(result.code, 0, command);
    assert.match(
      result.stderr,
      /Source JSON exceeds 256 MiB encoded limit/,
      command,
    );
    assert.equal(result.stderr.includes("ERR_STRING_TOO_LONG"), false);
    if (command === "export")
      await assert.rejects(readFile(join(output, "source.json")), {
        code: "ENOENT",
      });
  }
  assert.equal(
    methods.length,
    0,
    "oversized source must not cause target requests",
  );
});

test("import receipt check validates local source and target without remote requests or a registry", async (t) => {
  const root = await fixture(t),
    input = source();
  await exportPackage(input, root);
  const { client, methods } = await adminFixture(t, input);
  const args = [
    "import-check",
    "--package",
    root,
    "--source",
    join(root, "source.json"),
    "--admin-url",
    client.base.replace(/\/admin\/v1$/, "/"),
  ];
  const result = await runFaultCLI(args).done;
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    target: client.base,
    source_sha256: digest(JSON.stringify(input)),
    projects: input.projects.map((p) => p.id),
  });
  assert.equal(methods.length, 0);
  await assert.rejects(readFile(join(root, "registry.json")), {
    code: "ENOENT",
  });
  input.evidence = { revision: 2 };
  const changed = join(root, "current.json");
  await writeFile(changed, JSON.stringify(input));
  const retry = await runFaultCLI(
    args.map((arg) => (arg === join(root, "source.json") ? changed : arg)),
  ).done;
  assert.notEqual(retry.code, 0);
  assert.match(retry.stderr, /Source changed since export/);
  assert.equal(methods.length, 0);
});

test("preflight blocks source failures, binary imports, references and personal creator conflicts", async (t) => {
  const root = await fixture(t),
    input = source();
  input.documents[1]!.markdown = "![private](file:secret)";
  input.documents[2]!.creator_sub = randomUUID();
  input.documents.push({
    ...input.documents[1]!,
    id: randomUUID(),
    markdown: undefined,
    file: Buffer.from("DOCX").toString("base64"),
    format: "odt",
    blockers: ["office_session_not_sealed"],
  } as any);
  await exportPackage(input, root);
  const codes = (await checkPackage(root)).map((p) => p.code);
  assert.ok(codes.includes("internal_reference_resolution_required"));
  assert.ok(codes.includes("unsupported_binary_format"));
  assert.ok(codes.includes("personal_creator_conflict"));
  assert.ok(codes.includes("office_session_not_sealed"));
});

test("reject cycles, duplicate identities and cross-project parents before export", () => {
  const input = source();
  input.documents[0]!.parent_id = input.documents[0]!.id;
  assert.throws(() => validateSource(input), /hierarchy/);
  input.documents[0]!.parent_id = null;
  input.documents[2]!.parent_id = input.documents[0]!.id;
  assert.throws(() => validateSource(input), /hierarchy/);
  input.documents[2]!.parent_id = null;
  input.documents[2]!.id = input.documents[1]!.id;
  assert.throws(() => validateSource(input), /duplicate/);
});

test("package preflight blocks HTML private images and old document links before import", async (t) => {
  const root = await fixture(t),
    input = source();
  input.documents[1]!.markdown =
    '<img src="/api/client/temporary-files/private/content">';
  input.documents[2]!.markdown = `<a href="/documents/markdown/${input.documents[1]!.id}">old</a>`;
  await exportPackage(input, root);
  const problems = await checkPackage(root);
  for (const document of input.documents.slice(1))
    assert.ok(
      problems.some(
        (p) =>
          p.code === "internal_reference_resolution_required" &&
          p.resource === document.id,
      ),
    );
});

test("a source blocker cannot be removed from the manifest", async (t) => {
  const root = await fixture(t),
    input = source();
  input.documents[1]!.blockers.push("inactive_or_missing_identity");
  const manifest = await exportPackage(input, root);
  manifest.documents[1]!.blockers = [];
  await writeFile(join(root, "manifest.json"), JSON.stringify(manifest));
  await assert.rejects(loadPackage(root), /blocker removed/);
});

type Fault = {
  method: string;
  route: RegExp;
  remaining: number;
  after?: boolean;
  status?: number;
  hang?: boolean;
  onCommit?: () => void;
};

async function adminFixture(
  t: { after: (fn: () => Promise<void>) => void },
  input: Source,
  fault?: Fault,
) {
  const resources = new Map<string, any>(),
    keys = new Map<string, { body: string; resource: any }>();
  const methods: string[] = [];
  const uploads = new Map<string, any>();
  let dropped = false;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://localhost");
    const route = url.pathname.replace("/admin/v1/", "");
    methods.push(req.method!);
    const respond = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const fail = (after = false) => {
      if (
        !fault ||
        fault.remaining <= 0 ||
        fault.method !== req.method ||
        !fault.route.test(route) ||
        !!fault.after !== after
      )
        return false;
      fault.remaining--;
      fault.onCommit?.();
      if (fault.hang) return true;
      if (fault.status) respond(fault.status, {});
      else req.socket.destroy();
      return true;
    };
    if (fail()) return;
    if (req.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const bytes = Buffer.concat(chunks);
      let b: any,
        upload: { name: string; mime: string; bytes: Buffer } | undefined;
      let body = bytes.toString();
      if (req.headers["content-type"]?.startsWith("multipart/")) {
        const form = await new Response(bytes, {
          headers: { "content-type": req.headers["content-type"] },
        }).formData();
        b = {};
        for (const [key, value] of form) {
          if (typeof value === "string") b[key] = value;
          else
            upload = {
              name: value.name,
              mime: value.type,
              bytes: Buffer.from(await value.arrayBuffer()),
            };
        }
        body = JSON.stringify([
          b,
          upload!.name,
          upload!.mime,
          digest(upload!.bytes),
        ]);
      } else b = JSON.parse(body);
      const key = String(req.headers["idempotency-key"]),
        previous = keys.get(key);
      if (previous) {
        respond(previous.body === body ? 200 : 409, previous.resource);
        return;
      }
      const id = randomUUID().replaceAll("-", "");
      if (/^documents\/[^/]+\/(images|attachments)$/.test(route)) {
        const result = {
          id,
          name: upload!.name,
          size: upload!.bytes.length,
          href: `/studio/api/${route}/${id}`,
          url: `https://docs.invalid/studio/api/${route}/${id}`,
          version: 0,
        };
        uploads.set(id, { ...result, bytes: upload!.bytes });
        keys.set(key, { body, resource: result });
        if (fail(true)) return;
        respond(201, result);
        return;
      }
      const parent = resources.get(b.folder_id);
      const resource = {
        id,
        title: b.title,
        name: b.title,
        owner_sub: parent?.owner_sub ?? b.owner_sub,
        creator_sub: b.owner_sub,
        parent_id: b.type === "knowledge_base" ? null : b.folder_id,
        type:
          b.type ??
          (route === "documents/upload"
            ? (
                {
                  docx: "word",
                  xlsx: "sheet",
                  pptx: "slide",
                  pdf: "pdf",
                  vsdx: "diagram",
                } as Record<string, string>
              )[upload!.name.split(".").pop()!]
            : route === "folders"
              ? "folder"
              : route === "documents"
                ? "rich"
                : "markdown"),
        value: b.markdown,
        bytes: upload?.bytes,
        web_url: `https://docs.invalid/studio/docs/${id}`,
      };
      resources.set(id, resource);
      keys.set(key, { body, resource });
      // Simulate commit followed by a lost network acknowledgement.
      if (fail(true)) return;
      if (!fault && !dropped) {
        dropped = true;
        req.socket.destroy();
        return;
      }
      respond(201, resource);
      return;
    }
    if (req.method === "PUT" && route.endsWith("/permissions")) {
      let body = "";
      for await (const chunk of req) body += chunk;
      const permissions = JSON.parse(body);
      const target = resources.get(route.split("/")[1]!);
      if (
        route.startsWith("folders/") &&
        permissions.grants.some(
          (g: any) => g.principal_type === "group" && g.role === "admin",
        )
      ) {
        respond(400, {});
        return;
      }
      target.permissions = permissions;
      if (fail(true)) return;
      respond(200, permissions);
      return;
    }
    if (req.method === "PUT" && route.endsWith("/content")) {
      let body = "";
      for await (const chunk of req) body += chunk;
      const resource = resources.get(route.split("/")[1]!);
      if (!resource) {
        respond(404, {});
        return;
      }
      resource.value = JSON.parse(body).content.value;
      resource.version = (resource.version ?? 0) + 1;
      if (fail(true)) return;
      respond(200, { id: resource.id, version: 1 });
      return;
    }
    if (req.method !== "GET") {
      respond(500, {});
      return;
    }
    const [, id, op] = route.split("/");
    if (op === "children") {
      let items = [...resources.values()]
        .filter(
          (r) =>
            r.parent_id === id &&
            (id !== "default" ||
              r.owner_sub === url.searchParams.get("owner_sub")),
        )
        .sort((a, b) => a.id.localeCompare(b.id));
      if (url.searchParams.has("cursor"))
        items = items.filter((r) => r.id > url.searchParams.get("cursor")!);
      // Force pagination regardless of requested page size.
      respond(200, {
        items: items.slice(0, 1),
        has_more: items.length > 1,
        ...(items.length > 1 ? { next_cursor: items[0]!.id } : {}),
      });
      return;
    }
    const resource = resources.get(id!);
    if (!resource) {
      respond(404, {});
      return;
    }
    if (op === "download") {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(resource.bytes);
      return;
    }
    respond(
      200,
      op === "content"
        ? {
            version: resource.version ?? 0,
            format: "markdown",
            value: resource.value,
          }
        : resource,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        server.close((e) => (e ? reject(e) : resolve())),
      ),
  );
  const address = server.address() as { port: number };
  return {
    client: new AdminClient(`http://127.0.0.1:${address.port}`),
    resources,
    uploads,
    methods,
  };
}

test("staging resumes a lost create acknowledgement, preserves ownership and never publishes grants", async (t) => {
  const root = await fixture(t),
    input = source();
  await exportPackage(input, root);
  const { client, resources, methods } = await adminFixture(t, input);
  await assert.rejects(stagePackage(root, client));
  const result = await stagePackage(root, client);
  assert.equal(result.status, "staged_unpublished");
  assert.equal(resources.size, 4); // one knowledge base, one folder, two documents
  await stagePackage(root, client);
  assert.equal(resources.size, 4);
  assert.ok(methods.every((m) => m === "GET" || m === "POST"));
  assert.equal(
    [...resources.values()].filter((r) => r.parent_id === "default").length,
    1,
  );
  assert.equal((await verifyStaged(root, client)).permissions_verified, false);
  const text = [...resources.values()].find((r) => r.title === "正文")!;
  text.value = "new edits";
  await assert.rejects(verifyStaged(root, client), /content conflict/);
  await assert.rejects(stagePackage(root, client), /content conflict/);
  assert.equal(text.value, "new edits");
});

test("blocked package creates no target resources and concurrent package writers are rejected", async (t) => {
  const root = await fixture(t),
    input = source();
  input.documents[1]!.blockers = ["missing_yjs_state"];
  await exportPackage(input, root);
  const { client, methods } = await adminFixture(t, input);
  await assert.rejects(stagePackage(root, client), /Preflight blocked/);
  assert.equal(methods.length, 0);
  await withPackageLock(root, async () => {
    await assert.rejects(stagePackage(root, client));
  });
});

test("admin URL rejects remote HTTP and embedded credentials", () => {
  assert.throws(() => new AdminClient("http://10.10.4.141:18085"), /HTTPS/);
  assert.throws(
    () => new AdminClient("https://user:secret@docs.invalid"),
    /credentials/,
  );
  assert.throws(() => new AdminClient("https://docs.invalid/path"), /origin/);
});

test("rich snapshots import as online documents and project groups receive document admin grants", async (t) => {
  const root = await fixture(t),
    input = source();
  const d = input.documents[1]!;
  const y = new Y.Doc(),
    paragraph = new Y.XmlElement("paragraph"),
    text = new Y.XmlText();
  text.insert(0, "前在线正文后");
  text.format(1, 4, { bold: {}, strike: {} });
  text.format(3, 2, { textStyle: { color: "#ff0000" } });
  paragraph.insert(0, [text]);
  y.getXmlFragment("body").insert(0, [paragraph]);
  const bytes = Y.encodeStateAsUpdate(y);
  y.destroy();
  delete d.markdown;
  d.document_type = "document";
  d.state = Buffer.from(bytes).toString("base64");
  d.source_state_sha256 = digest(bytes);
  await exportPackage(input, root);
  const { client, resources, methods } = await adminFixture(t, input);
  await assert.rejects(stagePackage(root, client, true)); // simulated lost first create response
  const result = await stagePackage(root, client, true);
  assert.equal(result.status, "imported");
  assert.equal(result.grants_applied, true);
  const imported = [...resources.values()].find((r) => r.title === d.title)!;
  assert.equal(imported.type, "rich");
  assert.equal(
    new MarkdownIt().render(imported.value),
    "<p>前<s><strong>在线正文</strong></s>后</p>\n",
  );
  assert.equal(methods.filter((m) => m === "PUT").length, 2);
  assertPublished(input, resources);
  await stagePackage(root, client, true);
  assert.equal(methods.filter((m) => m === "PUT").length, 2);
});

test("table block code is preserved in the source package and blocks all remote writes", async (t) => {
  const root = await fixture(t),
    input = source(),
    d = input.documents[1]!;
  const y = new Y.Doc();
  const table = new Y.XmlElement("table"),
    row = new Y.XmlElement("tableRow"),
    cell = new Y.XmlElement("tableCell"),
    code = new Y.XmlElement("codeBlock"),
    text = new Y.XmlText();
  text.insert(0, "a\nb");
  code.setAttribute("language", "js");
  code.insert(0, [text]);
  cell.insert(0, [code]);
  row.insert(0, [cell]);
  table.insert(0, [row]);
  y.getXmlFragment("body").insert(0, [table]);
  const bytes = Y.encodeStateAsUpdate(y);
  y.destroy();
  delete d.markdown;
  d.document_type = "document";
  d.engine = "yjs";
  d.state = Buffer.from(bytes).toString("base64");
  d.source_state_sha256 = digest(bytes);
  const manifest = await exportPackage(input, root);
  assert.deepEqual(manifest.documents[1]!.blockers, [
    "table_code_block_not_supported",
  ]);
  assert.equal(manifest.documents[1]!.artifact, undefined);
  assert.deepEqual(
    JSON.parse(await readFile(join(root, "source.json"), "utf8")),
    input,
  );
  assert.ok(
    (await checkPackage(root)).some(
      (p) => p.resource === d.id && p.code === "table_code_block_not_supported",
    ),
  );
  const { client, methods, resources } = await adminFixture(t, input);
  await assert.rejects(stagePackage(root, client, true), /Preflight blocked/);
  assert.equal(methods.length, 0);
  assert.equal(resources.size, 0);
});

test("unsupported cell blocks produce explicit package blockers before any target requests", async (t) => {
  const paragraph: RichNode = {
    type: "paragraph",
    content: [{ type: "text", text: "original cell text" }],
  };
  const cases: { name: string; content: RichNode[] }[] = [
    {
      name: "heading",
      content: [
        { type: "heading", attrs: { level: 2 }, content: paragraph.content },
      ],
    },
    {
      name: "blockquote",
      content: [{ type: "blockquote", content: [paragraph] }],
    },
    {
      name: "bulletList",
      content: [
        {
          type: "bulletList",
          content: [{ type: "listItem", content: [paragraph] }],
        },
      ],
    },
    {
      name: "orderedList",
      content: [
        {
          type: "orderedList",
          content: [{ type: "listItem", content: [paragraph] }],
        },
      ],
    },
    {
      name: "taskList",
      content: [
        {
          type: "taskList",
          content: [
            {
              type: "taskItem",
              attrs: { checked: true },
              content: [paragraph],
            },
          ],
        },
      ],
    },
    { name: "multiple paragraphs", content: [paragraph, paragraph] },
  ];
  for (const scenario of cases)
    await t.test(scenario.name, async (child) => {
      const root = await fixture(child),
        input = source(),
        d = input.documents[1]!;
      function xml(node: RichNode): Y.XmlElement | Y.XmlText {
        if (node.type === "text") {
          const text = new Y.XmlText();
          text.insert(0, node.text ?? "");
          return text;
        }
        const element = new Y.XmlElement(node.type);
        for (const [key, value] of Object.entries(node.attrs ?? {}))
          element.setAttribute(key, String(value));
        element.insert(0, (node.content ?? []).map(xml));
        return element;
      }
      const y = new Y.Doc();
      y.getXmlFragment("body").insert(0, [
        xml({
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [{ type: "tableCell", content: scenario.content }],
            },
          ],
        }),
      ]);
      const bytes = Y.encodeStateAsUpdate(y);
      y.destroy();
      delete d.markdown;
      d.document_type = "document";
      d.engine = "yjs";
      d.state = Buffer.from(bytes).toString("base64");
      d.source_state_sha256 = digest(bytes);
      const manifest = await exportPackage(input, root);
      assert.deepEqual(manifest.documents[1]!.blockers, [
        "table_block_structure_not_supported",
      ]);
      assert.equal(manifest.documents[1]!.artifact, undefined);
      assert.deepEqual(
        JSON.parse(await readFile(join(root, "source.json"), "utf8")),
        input,
      );
      assert.ok(
        (await checkPackage(root)).some(
          (p) =>
            p.resource === d.id &&
            p.code === "table_block_structure_not_supported",
        ),
      );
      const { client, methods, resources } = await adminFixture(child, input);
      await assert.rejects(
        stagePackage(root, client, true),
        /Preflight blocked/,
      );
      assert.equal(methods.length, 0);
      assert.equal(resources.size, 0);
    });
});

test("cyclic document references are filled after stable IDs and never carry old URL credentials", async (t) => {
  const root = await fixture(t),
    input = source();
  const a = input.documents[1]!,
    b = input.documents[2]!;
  a.markdown = `[个人](https://old.invalid/documents/markdown/${b.id}?token=secret)`;
  b.markdown = `[项目](/documents/document/${a.id})`;
  await exportPackage(input, root);
  assert.deepEqual(await checkPackage(root), []);
  const { client, resources } = await adminFixture(t, input);
  await assert.rejects(stagePackage(root, client, true));
  await stagePackage(root, client, true);
  const da = [...resources.values()].find((r) => r.title === a.title)!;
  const db = [...resources.values()].find((r) => r.title === b.title)!;
  assert.equal(da.value, `[个人](${db.web_url})`);
  assert.equal(db.value, `[项目](${da.web_url})`);
  assert.ok(!da.value.includes("secret"));
  await stagePackage(root, client, true);
  assert.equal(resources.size, 4);
  da.value = "";
  await assert.rejects(
    stagePackage(root, client, true),
    /Referenced target content conflict/,
  );
  assert.equal(da.value, "");
});

test("autolinks pass preflight and import with resolved destinations", async (t) => {
  const root = await fixture(t),
    input = source();
  const a = input.documents[1]!,
    b = input.documents[2]!;
  a.markdown = `<https://chat.test/documents/markdown/${b.id}?token=old#section>`;
  b.markdown = `<https://chat.test/documents/document/${a.id}>`;
  await exportPackage(input, root);
  assert.deepEqual(await checkPackage(root), []);
  const { client, resources } = await adminFixture(t, input);
  await assert.rejects(stagePackage(root, client, true)); // lost first create response
  await stagePackage(root, client, true);
  const importedA = [...resources.values()].find((r) => r.title === a.title)!;
  const importedB = [...resources.values()].find((r) => r.title === b.title)!;
  assert.equal(importedA.value, `<${importedB.web_url}>`);
  assert.equal(importedB.value, `<${importedA.web_url}>`);
  await stagePackage(root, client, true);
  assert.equal(resources.size, 4);
  assert.equal(
    (await verifyStaged(root, client)).status,
    "staged_content_verified",
  );
});

test("same-title Markdown documents remain distinct across project and personal roots", async (t) => {
  const root = await fixture(t),
    input = source();
  input.documents[1]!.title = "同名文档";
  input.documents[2]!.title = "同名文档";
  await exportPackage(input, root);
  assert.deepEqual(await checkPackage(root), []);
  const { client, resources } = await adminFixture(t, input);
  await assert.rejects(stagePackage(root, client, true));
  await stagePackage(root, client, true);
  const documents = [...resources.values()].filter(
    (r) => r.title === "同名文档",
  );
  assert.equal(documents.length, 2);
  assert.notEqual(documents[0].id, documents[1].id);
  assert.notEqual(documents[0].parent_id, documents[1].parent_id);
  await stagePackage(root, client, true);
  assert.equal(resources.size, 4);
});

test("preflight rejects target limits and incomplete permission/reference mappings", async (t) => {
  const cases: {
    name: string;
    code: string;
    change: (input: Source) => void;
  }[] = [
    {
      name: "blank project name",
      code: "knowledge_base_title_limit",
      change: (s) => {
        s.projects[0]!.title = " ";
      },
    },
    {
      name: "long project name",
      code: "knowledge_base_title_limit",
      change: (s) => {
        s.projects[0]!.title = "项".repeat(101);
      },
    },
    {
      name: "too many groups",
      code: "grant_limit",
      change: (s) => {
        s.projects[0]!.groups = Array.from({ length: 101 }, () => randomUUID());
      },
    },
    {
      name: "personal group grants",
      code: "personal_group_conflict",
      change: (s) => {
        s.projects[1]!.groups = [randomUUID()];
      },
    },
    {
      name: "long folder title",
      code: "title_limit",
      change: (s) => {
        s.documents[0]!.title = "目".repeat(101);
      },
    },
    {
      name: "long document title",
      code: "title_limit",
      change: (s) => {
        s.documents[1]!.title = "文".repeat(161);
      },
    },
    {
      name: "trimmed title",
      code: "title_limit",
      change: (s) => {
        s.documents[1]!.title = " 正文 ";
      },
    },
    {
      name: "markdown extension",
      code: "markdown_title_normalization_required",
      change: (s) => {
        s.documents[1]!.title = "正文.md";
      },
    },
    {
      name: "reference outside package",
      code: "reference_outside_package",
      change: (s) => {
        s.documents[1]!.markdown = `[其他](/documents/markdown/${randomUUID()})`;
      },
    },
  ];
  for (const scenario of cases)
    await t.test(scenario.name, async (child) => {
      const input = source(),
        root = await fixture(child);
      scenario.change(input);
      await exportPackage(input, root);
      const problems = await checkPackage(root);
      assert.ok(
        problems.some((p) => p.code === scenario.code),
        JSON.stringify(problems),
      );
      let requests = 0;
      const client = {
        base: "https://unused.invalid/admin/v1",
        request: async () => {
          requests++;
          throw new Error("must not create resources");
        },
      } as unknown as AdminClient;
      await assert.rejects(stagePackage(root, client, true));
      assert.equal(requests, 0);
    });
});

function runFaultCLI(args: string[], fault = "") {
  const worker = fileURLToPath(
    new URL("../acceptance/fault-worker.mjs", import.meta.url),
  );
  const child = spawn(process.execPath, ["--import", "tsx", worker, ...args], {
    env: { ...process.env, MIGRATION_TEST_FAULT: fault },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "",
    stderr = "";
  const deadline = setTimeout(() => {
    stderr += "test worker exceeded 15 seconds";
    child.kill("SIGKILL");
  }, 15000);
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const done = new Promise<{
    code: number | null;
    signal: string | null;
    stdout: string;
    stderr: string;
  }>((resolve, reject) => {
    child.on("error", (error) => {
      clearTimeout(deadline);
      reject(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(deadline);
      resolve({ code, signal, stdout, stderr });
    });
  });
  return { child, done };
}

function linkedSource() {
  const input = source();
  input.documents[1]!.markdown = `[个人](/documents/markdown/${input.documents[2]!.id})`;
  input.documents[2]!.markdown = `[项目](/documents/markdown/${input.documents[1]!.id})`;
  return input;
}

async function importArgs(root: string, client: AdminClient) {
  return [
    "import",
    "--package",
    root,
    "--source",
    join(root, "source.json"),
    "--admin-url",
    client.base,
  ];
}

function assertPublished(input: Source, resources: Map<string, any>) {
  assert.equal(resources.size, 4);
  const kb = [...resources.values()].find((r) => r.type === "knowledge_base");
  assert.deepEqual(kb.permissions, {
    permission_mode: "restricted",
    grants: input.projects[0]!.groups.map((principal_id) => ({
      principal_type: "group",
      principal_id,
      role: "editor",
    })),
  });
  for (const d of input.documents.filter((d) => d.kind === "document")) {
    const resource = [...resources.values()].find((r) => r.title === d.title);
    const project = input.projects.find((p) => p.id === d.project_id)!;
    if (project.personal) assert.equal(resource.permissions, undefined);
    else
      assert.deepEqual(resource.permissions, {
        permission_mode: "inherit",
        grants: project.groups.map((principal_id) => ({
          principal_type: "group",
          principal_id,
          role: "admin",
        })),
      });
  }
}

test("export killed mid-write or out of disk preserves failed package and recovers to a fresh path", async (t) => {
  for (const fault of ["export-kill", "export-enospc"])
    await t.test(fault, async (child) => {
      const root = await fixture(child),
        input = source();
      const sourcePath = root + "-source.json";
      await writeFile(sourcePath, JSON.stringify(input));
      const args = ["export", "--source", sourcePath, "--package", root];
      const failed = await runFaultCLI(args, fault).done;
      if (fault === "export-kill") assert.equal(failed.signal, "SIGKILL");
      else assert.notEqual(failed.code, 0, failed.stdout);
      await assert.rejects(loadPackage(root));
      assert.deepEqual(
        JSON.parse(await readFile(join(root, "source.json"), "utf8")),
        input,
      );
      const before = await readFile(join(root, "source.json"));
      assert.notEqual((await runFaultCLI(args).done).code, 0);
      assert.deepEqual(await readFile(join(root, "source.json")), before);
      const recovered = root + "-recovered";
      const result = await runFaultCLI([
        "export",
        "--source",
        sourcePath,
        "--package",
        recovered,
      ]).done;
      assert.equal(result.code, 0, result.stderr);
      assert.deepEqual(await checkPackage(recovered), []);
      const manifest = await loadPackage(recovered);
      assert.equal(manifest.documents.length, input.documents.length);
    });
});

test("import HTTP failures at creation, content backfill and permissions resume with exact resources and grants", async (t) => {
  for (const phase of ["create", "content", "permissions"] as const) {
    for (const status of [429, 500, 503])
      await t.test(`${phase} HTTP ${status}`, async (child) => {
        const input = linkedSource(),
          root = await fixture(child);
        await exportPackage(input, root);
        const fault: Fault = {
          method: phase === "create" ? "POST" : "PUT",
          route: phase === "create" ? /^markdown$/ : new RegExp(`/${phase}$`),
          status,
          remaining: 2,
        };
        const { client, resources } = await adminFixture(child, input, fault);
        for (let attempt = 0; attempt < 2; attempt++) {
          await assert.rejects(
            stagePackage(root, client, true),
            new RegExp(`HTTP ${status}`),
          );
          const registry = JSON.parse(
            await readFile(join(root, "registry.json"), "utf8"),
          );
          assert.notEqual(registry.status, "imported");
        }
        assert.equal(
          (await stagePackage(root, client, true)).status,
          "imported",
        );
        await verifyStaged(root, client);
        assertPublished(input, resources);
        await stagePackage(root, client, true);
        assertPublished(input, resources);
      });
  }
});

test("content and permission commits with lost responses resume without overwriting or duplicate resources", async (t) => {
  for (const phase of ["content", "permissions"])
    await t.test(phase, async (child) => {
      const input = linkedSource(),
        root = await fixture(child);
      await exportPackage(input, root);
      const fault: Fault = {
        method: "PUT",
        route: new RegExp(`/${phase}$`),
        after: true,
        remaining: 1,
      };
      const { client, resources } = await adminFixture(child, input, fault);
      await assert.rejects(stagePackage(root, client, true));
      assert.equal((await stagePackage(root, client, true)).status, "imported");
      await verifyStaged(root, client);
      assertPublished(input, resources);
    });
});

test("import killed after creation, content or permission commits resumes in a new process", async (t) => {
  for (const phase of ["create", "content", "permissions"])
    await t.test(phase, async (child) => {
      const input = linkedSource(),
        root = await fixture(child);
      await exportPackage(input, root);
      let running: ReturnType<typeof runFaultCLI>;
      const fault: Fault = {
        method: phase === "create" ? "POST" : "PUT",
        route: phase === "create" ? /^markdown$/ : new RegExp(`/${phase}$`),
        after: true,
        remaining: 1,
        onCommit: () => {
          running.child.kill("SIGKILL");
        },
      };
      const { client, resources } = await adminFixture(child, input, fault);
      const args = await importArgs(root, client);
      running = runFaultCLI(args);
      const failed = await running.done;
      assert.equal(failed.signal, "SIGKILL");
      if (phase === "create")
        assert.ok(resources.size > 0 && resources.size < 4);
      else assert.equal(resources.size, 4);
      const blocked = await runFaultCLI(args).done;
      assert.notEqual(blocked.code, 0);
      assert.match(blocked.stderr, /EEXIST/);
      // Matches the documented operator procedure: child has exited and the
      // interrupted request has completed; only the stale package lock is removed.
      await rm(join(root, ".migration-lock"), { recursive: true });
      const recovered = await runFaultCLI(args).done;
      assert.equal(recovered.code, 0, recovered.stderr);
      assertPublished(input, resources);
      await verifyStaged(root, client);
    });
});

test("registry disk-full failure keeps the last valid receipt and recovers committed creates", async (t) => {
  const input = linkedSource(),
    root = await fixture(t);
  await exportPackage(input, root);
  const { client, resources } = await adminFixture(t, input, {
    method: "NEVER",
    route: /never/,
    remaining: 0,
  });
  const args = await importArgs(root, client);
  const failed = await runFaultCLI(args, "registry-enospc").done;
  assert.notEqual(failed.code, 0);
  assert.match(failed.stderr, /ENOSPC/);
  const registry = JSON.parse(
    await readFile(join(root, "registry.json"), "utf8"),
  );
  assert.equal(Object.keys(registry.resources).length, 0);
  assert.equal(resources.size, 1);
  const result = await runFaultCLI(args).done;
  assert.equal(result.code, 0, result.stderr);
  assertPublished(input, resources);
});

test("repeated real fetch timeouts are recoverable with the same package", async (t) => {
  const input = linkedSource(),
    root = await fixture(t);
  await exportPackage(input, root);
  const fault: Fault = {
    method: "POST",
    route: /^folders$/,
    remaining: 2,
    hang: true,
  };
  const { client, resources } = await adminFixture(t, input, fault);
  const args = await importArgs(root, client);
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await runFaultCLI(args, "timeout").done;
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /timeout|aborted/i);
    assert.equal(resources.size, 0);
  }
  const result = await runFaultCLI(args).done;
  assert.equal(result.code, 0, result.stderr);
  assertPublished(input, resources);
});

test("content and grant receipt disk failures recover operations already committed remotely", async (t) => {
  for (const phase of ["content", "grants"])
    await t.test(phase, async (child) => {
      const input = linkedSource(),
        root = await fixture(child);
      await exportPackage(input, root);
      const { client, resources } = await adminFixture(child, input, {
        method: "NEVER",
        route: /never/,
        remaining: 0,
      });
      const args = await importArgs(root, client);
      const failed = await runFaultCLI(args, `registry-enospc-${phase}`).done;
      assert.notEqual(failed.code, 0);
      assert.match(failed.stderr, /ENOSPC/);
      const registry = JSON.parse(
        await readFile(join(root, "registry.json"), "utf8"),
      );
      assert.notEqual(registry.status, "imported");
      assert.equal(resources.size, 4);
      const result = await runFaultCLI(args).done;
      assert.equal(result.code, 0, result.stderr);
      await verifyStaged(root, client);
      assertPublished(input, resources);
    });
});

test("permission publication resumes after some knowledge bases are already granted", async (t) => {
  const input = linkedSource(),
    root = await fixture(t);
  const second = {
    ...input.projects[0]!,
    id: randomUUID(),
    title: "第二项目",
    groups: [randomUUID()],
  };
  input.projects.push(second);
  await exportPackage(input, root);
  const fault: Fault = { method: "PUT", route: /never/, remaining: 0 };
  const { client, resources } = await adminFixture(t, input, fault);
  await stagePackage(root, client);
  const registry = JSON.parse(
    await readFile(join(root, "registry.json"), "utf8"),
  );
  fault.route = new RegExp(
    `^folders/${registry.resources[`project:${second.id}`].id}/permissions$`,
  );
  fault.remaining = 1;
  fault.status = 503;
  await assert.rejects(stagePackage(root, client, true), /HTTP 503/);
  const partial = JSON.parse(
    await readFile(join(root, "registry.json"), "utf8"),
  );
  assert.deepEqual(Object.keys(partial.grants), [input.projects[0]!.id]);
  assert.notEqual(partial.status, "imported");
  assert.equal((await stagePackage(root, client, true)).status, "imported");
  const complete = JSON.parse(
    await readFile(join(root, "registry.json"), "utf8"),
  );
  assert.equal(Object.keys(complete.grants).length, 2);
  assert.equal(resources.size, 5);
  for (const p of [input.projects[0]!, second]) {
    const kb = resources.get(complete.resources[`project:${p.id}`].id);
    assert.deepEqual(
      kb.permissions.grants.map((g: any) => g.principal_id),
      p.groups,
    );
  }
  await verifyStaged(root, client);
});

test("old imported packages require and receive document admin grants without recreating resources", async (t) => {
  const root = await fixture(t),
    input = source();
  await exportPackage(input, root);
  const { client, resources, methods } = await adminFixture(t, input, {
    method: "PUT",
    route: /^never$/,
    remaining: 0,
  });
  await stagePackage(root, client, true);
  const registryPath = join(root, "registry.json");
  const registry = JSON.parse(await readFile(registryPath, "utf8"));
  delete registry.document_grants;
  for (const r of resources.values())
    if (r.type !== "knowledge_base") delete r.permissions;
  await writeFile(registryPath, JSON.stringify(registry));
  const args = [
    "finalize-check",
    "--package",
    root,
    "--source",
    join(root, "source.json"),
    "--admin-url",
    client.base,
  ];
  const incomplete = await runFaultCLI(args).done;
  assert.notEqual(incomplete.code, 0);
  assert.match(
    incomplete.stderr,
    /Missing document management permission receipt/,
  );
  const writes = methods.filter((m) => m === "PUT").length;
  const creates = methods.filter((m) => m === "POST").length;
  await stagePackage(root, client, false);
  assert.equal(methods.filter((m) => m === "PUT").length, writes);
  await stagePackage(root, client, true);
  assertPublished(input, resources);
  assert.equal(methods.filter((m) => m === "PUT").length, writes + 1);
  assert.equal(methods.filter((m) => m === "POST").length, creates);
  assert.equal((await runFaultCLI(args).done).code, 0);
  await stagePackage(root, client, true);
  assert.equal(methods.filter((m) => m === "PUT").length, writes + 1);
});

test("lost document admin grant response resumes and verifies the exact group role", async (t) => {
  const root = await fixture(t),
    input = source();
  await exportPackage(input, root);
  const { client, resources } = await adminFixture(t, input, {
    method: "PUT",
    route: /^documents\/.*\/permissions$/,
    remaining: 1,
    after: true,
  });
  await assert.rejects(stagePackage(root, client, true));
  const partial = JSON.parse(
    await readFile(join(root, "registry.json"), "utf8"),
  );
  assert.notEqual(partial.status, "imported");
  assert.deepEqual(partial.document_grants, {});
  await stagePackage(root, client, true);
  assertPublished(input, resources);
});

function resourceSource() {
  const input = linkedSource(),
    d = input.documents[1]!;
  const image = randomUUID(),
    file = randomUUID();
  const y = new Y.Doc();
  const picture = new Y.XmlElement("documentImage");
  picture.setAttribute("fileId", image);
  picture.setAttribute("alt", "原图");
  const paragraph = new Y.XmlElement("paragraph"),
    text = new Y.XmlText();
  text.insert(0, "报告.bin", { link: { href: `attachment:${file}` } });
  paragraph.insert(0, [text]);
  y.getXmlFragment("body").insert(0, [picture, paragraph]);
  y.getXmlFragment("body").insert(1, [picture.clone()]);
  const bytes = Y.encodeStateAsUpdate(y);
  y.destroy();
  delete d.markdown;
  d.state = Buffer.from(bytes).toString("base64");
  d.source_state_sha256 = digest(bytes);
  d.engine = "yjs";
  d.document_type = "document";
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
    "base64",
  );
  const attachment = Buffer.from("binary attachment\x00\xff", "latin1");
  input.assets = {
    [image]: {
      mime: "image/png",
      data: png.toString("base64"),
      sha256: digest(png),
    },
    [file]: {
      mime: "application/octet-stream",
      data: attachment.toString("base64"),
      sha256: digest(attachment),
    },
  };
  return { input, image, file, png, attachment };
}

test("managed rich external images and mail links pass preflight and staging", async (t) => {
  const { input, image, png } = resourceSource();
  const d = input.documents[1]!;
  const y = new Y.Doc();
  const picture = new Y.XmlElement("documentImage");
  picture.setAttribute(
    "externalUrl",
    `https://files.example/objects/temporary-files/standard/2026/12/20/${image}?signature=example`,
  );
  const paragraph = new Y.XmlElement("paragraph"),
    text = new Y.XmlText();
  text.insert(0, "联系作者", { link: { href: "mailto:alice@example.md" } });
  paragraph.insert(0, [text]);
  y.getXmlFragment("body").insert(0, [picture, paragraph]);
  const bytes = Y.encodeStateAsUpdate(y);
  y.destroy();
  d.state = Buffer.from(bytes).toString("base64");
  d.source_state_sha256 = digest(bytes);
  const root = await fixture(t);
  await exportPackage(input, root);
  assert.deepEqual(await checkPackage(root), []);
  const { client, resources, uploads } = await adminFixture(t, input, {
    method: "NEVER",
    route: /never/,
    remaining: 0,
  });
  await stagePackage(root, client);
  assert.equal(uploads.size, 1);
  assert.deepEqual([...uploads.values()][0].bytes, png);
  const imported = [...resources.values()].find((r) => r.title === d.title)!;
  assert.ok(imported.value.includes("mailto:alice@example.md"));
  assert.ok(imported.value.includes([...uploads.values()][0].href));
  await verifyStaged(root, client);
});

test("Markdown linked images and reference-style attachments migrate with bytes and filenames intact", async (t) => {
  for (const linkedImage of [true, false])
    await t.test(
      linkedImage ? "linked image" : "reference attachment",
      async (child) => {
        const { input, image, file, png, attachment } = resourceSource();
        const d = input.documents[1]!;
        delete d.state;
        delete d.source_state_sha256;
        d.engine = "";
        d.document_type = "markdown";
        d.markdown = linkedImage
          ? `[![Preview](attachment:${image})](attachment:${file})`
          : `[report.pdf][report]\n\n[report]: attachment:${file}`;
        const root = await fixture(child);
        await exportPackage(input, root);
        assert.deepEqual(await checkPackage(root), []);
        const { client, resources, uploads } = await adminFixture(
          child,
          input,
          {
            method: "NEVER",
            route: /never/,
            remaining: 0,
          },
        );
        await stagePackage(root, client);
        const imported = [...resources.values()].find(
          (r) => r.title === d.title,
        )!;
        const report = [...uploads.values()].find((r) =>
          r.href.includes("/attachments/"),
        )!;
        assert.deepEqual(report.bytes, attachment);
        if (linkedImage) {
          const picture = [...uploads.values()].find((r) =>
            r.href.includes("/images/"),
          )!;
          assert.deepEqual(picture.bytes, png);
          assert.equal(
            imported.value,
            `[![Preview](${picture.href})](${report.href})`,
          );
        } else {
          assert.equal(report.name, "report.pdf");
          assert.equal(
            imported.value,
            `[report.pdf][report]\n\n[report]: ${report.href}`,
          );
        }
        await verifyStaged(root, client);
      },
    );
});

test("attachment autolinks and indented multiline labels remain clickable after staging and verification", async (t) => {
  const input = source(),
    root = await fixture(t);
  const url = "https://files.example/report.pdf",
    data = Buffer.from("attachment bytes");
  input.documents[1]!.markdown = `<${url}>\n\n[report.pdf\n   ](${url})`;
  input.assets = {
    [url]: {
      mime: "application/pdf",
      data: data.toString("base64"),
      sha256: digest(data),
    },
  };
  await exportPackage(input, root);
  const { client, resources, uploads } = await adminFixture(t, input, {
    method: "NEVER",
    route: /never/,
    remaining: 0,
  });
  await stagePackage(root, client, true);
  const remote = [...resources.values()].find(
    (r) => r.title === input.documents[1]!.title,
  )!;
  const upload = [...uploads.values()][0]!;
  assert.ok(
    new MarkdownIt().render(remote.value).includes(`href="${upload.href}"`),
  );
  assert.equal(
    new MarkdownIt()
      .parseInline(remote.value, {})
      .flatMap((t) => t.children ?? [])
      .filter(
        (t) => t.type === "link_open" && t.attrGet("href") === upload.href,
      ).length,
    2,
  );
  assert.deepEqual(upload.bytes, data);
  await verifyStaged(root, client);
  await stagePackage(root, client, true);
  assert.equal(uploads.size, 1);
});

test("offline resource URLs without recognized suffixes upload and rewrite through finalize", async (t) => {
  for (const rich of [false, true])
    await t.test(`rich=${rich}`, async (child) => {
      const input = source(),
        root = await fixture(child);
      const urls = [
        "https://files.example/download?token=expiring",
        "https://files.example/report.bin",
      ];
      const data = Buffer.from("offline attachment bytes");
      input.assets = Object.fromEntries(
        urls.map((url) => [
          url,
          {
            mime: "application/octet-stream",
            data: data.toString("base64"),
            sha256: digest(data),
          },
        ]),
      );
      const d = input.documents[1]!;
      if (rich) {
        const y = new Y.Doc();
        for (const url of urls) {
          const paragraph = new Y.XmlElement("paragraph"),
            text = new Y.XmlText();
          text.insert(0, "report.bin", { link: { href: url } });
          paragraph.insert(0, [text]);
          y.getXmlFragment("body").push([paragraph]);
        }
        const bytes = Y.encodeStateAsUpdate(y);
        y.destroy();
        delete d.markdown;
        d.document_type = "document";
        d.engine = "yjs";
        d.state = Buffer.from(bytes).toString("base64");
        d.source_state_sha256 = digest(bytes);
      } else
        d.markdown = `[download](${urls[0]})\n\n[report.bin][ref]\n\n[ref]: ${urls[1]}`;
      await exportPackage(input, root);
      assert.deepEqual(await checkPackage(root), []);
      const { client, resources, uploads } = await adminFixture(child, input, {
        method: "NEVER",
        route: /never/,
        remaining: 0,
      });
      await stagePackage(root, client, true);
      assert.equal(uploads.size, 2);
      const remote = [...resources.values()].find((r) => r.title === d.title)!;
      for (const url of urls) assert.equal(remote.value.includes(url), false);
      for (const upload of uploads.values()) {
        assert.deepEqual(upload.bytes, data);
        assert.ok(
          new MarkdownIt()
            .render(remote.value)
            .includes(`href="${upload.href}"`),
        );
      }
      await verifyStaged(root, client);
      await stagePackage(root, client, true);
      assert.equal(uploads.size, 2);
      const final = await runFaultCLI([
        "finalize-check",
        "--package",
        root,
        "--source",
        join(root, "source.json"),
        "--admin-url",
        client.base,
      ]).done;
      assert.equal(final.code, 0, final.stderr);
    });
});

test("relative offline resources and code-span image labels survive discovery, import and finalize", async (t) => {
  const { input, image, png } = resourceSource(),
    root = await fixture(t);
  const d = input.documents[1]!;
  delete d.state;
  delete d.source_state_sha256;
  d.engine = "";
  d.document_type = "markdown";
  d.markdown =
    "![`a]b`](attachment:" +
    image +
    ")\n\n![``a]b`c``](images/x.png)\n\n[report.bin](../files/report.bin)";
  const attachment = Buffer.from("relative attachment");
  input.assets!["images/x.png"] = {
    mime: "image/png",
    data: png.toString("base64"),
    sha256: digest(png),
  };
  input.assets!["../files/report.bin"] = {
    mime: "application/octet-stream",
    data: attachment.toString("base64"),
    sha256: digest(attachment),
  };
  assert.deepEqual(await resourceIDs(input), [image]);
  await exportPackage(input, root);
  assert.deepEqual(await checkPackage(root), []);
  const { client, resources, uploads } = await adminFixture(t, input, {
    method: "NEVER",
    route: /never/,
    remaining: 0,
  });
  await stagePackage(root, client, true);
  assert.equal(uploads.size, 3);
  const remote = [...resources.values()].find((r) => r.title === d.title)!;
  const tokens = new MarkdownIt()
    .parseInline(remote.value, {})
    .flatMap((t) => t.children ?? []);
  assert.equal(tokens.filter((t) => t.type === "image").length, 2);
  for (const upload of uploads.values()) {
    assert.ok(remote.value.includes(upload.href));
    assert.deepEqual(
      upload.bytes,
      upload.href.includes("/images/") ? png : attachment,
    );
  }
  assert.ok(remote.value.includes("![`a]b`]("));
  assert.ok(remote.value.includes("![``a]b`c``]("));
  await verifyStaged(root, client);
  await stagePackage(root, client, true);
  assert.equal(uploads.size, 3);
  const final = await runFaultCLI([
    "finalize-check",
    "--package",
    root,
    "--source",
    join(root, "source.json"),
    "--admin-url",
    client.base,
  ]).done;
  assert.equal(final.code, 0, final.stderr);
});

test("resource planning parses the validated source package once per operation across documents", async (t) => {
  const { input } = resourceSource();
  const template = input.documents[2]!;
  for (let i = 0; i < 8; i++)
    input.documents.push({
      ...template,
      id: randomUUID(),
      title: `plain-${i}`,
      markdown: `body ${i}`,
    });
  const root = await fixture(t);
  await exportPackage(input, root);
  const packaged = await readFile(join(root, "source.json"), "utf8");
  const { client } = await adminFixture(t, input, {
    method: "NEVER",
    route: /never/,
    remaining: 0,
  });
  const parse = JSON.parse;
  let sourceParses = 0;
  t.mock.method(JSON, "parse", (text: string, ...args: any[]) => {
    if (text === packaged) sourceParses++;
    return parse(text, ...args);
  });
  assert.deepEqual(await checkPackage(root), []);
  assert.equal(sourceParses, 1);
  await stagePackage(root, client);
  assert.equal(
    sourceParses,
    2,
    "staging shares assets across preflight, uploads and verification",
  );
  await verifyStaged(root, client);
  assert.equal(
    sourceParses,
    3,
    "a separate verification reloads and validates the package",
  );
  await writeFile(
    join(root, "source.json"),
    JSON.stringify({ ...input, evidence: { changed: true } }),
  );
  await assert.rejects(
    checkPackage(root),
    /checksum/,
    "operations must not reuse a stale validated package",
  );
});

test("uploads exact image/file bytes once per document and replaces repeated references with stable hrefs", async (t) => {
  const { input, image, file, png, attachment } = resourceSource(),
    root = await fixture(t);
  await exportPackage(input, root);
  assert.deepEqual(await checkPackage(root), []);
  const { client, resources, uploads } = await adminFixture(t, input, {
    method: "NEVER",
    route: /never/,
    remaining: 0,
  });
  await stagePackage(root, client, true);
  assert.equal(uploads.size, 2);
  const imported = [...resources.values()].find(
    (r) => r.title === input.documents[1]!.title,
  )!;
  assert.ok(!imported.value.includes("attachment:"));
  assert.ok(!imported.value.includes("data:image"));
  const uploadedImage = [...uploads.values()].find((r) =>
    r.href.includes("/images/"),
  );
  const uploadedFile = [...uploads.values()].find((r) =>
    r.href.includes("/attachments/"),
  );
  assert.deepEqual(uploadedImage.bytes, png);
  assert.deepEqual(uploadedFile.bytes, attachment);
  assert.equal(imported.value.split(uploadedImage.href).length - 1, 2);
  assert.ok(imported.value.includes(uploadedFile.href));
  await stagePackage(root, client, true);
  assert.equal(uploads.size, 2);
  await verifyStaged(root, client);
  const registry = JSON.parse(
    await readFile(join(root, "registry.json"), "utf8"),
  );
  assert.ok(registry.uploads[input.documents[1]!.id][image]);
  assert.ok(registry.uploads[input.documents[1]!.id][file]);
  imported.value = "用户已编辑";
  await assert.rejects(stagePackage(root, client, true), /content conflict/);
  assert.equal(imported.value, "用户已编辑");
});

test("successful media uploads need no remote byte reads during import, verification or finalize", async (t) => {
  const { input } = resourceSource(),
    root = await fixture(t);
  await exportPackage(input, root);
  const fault: Fault = {
    method: "GET",
    route: /^documents\/[^/]+\/(images|attachments)\//,
    remaining: 1,
    status: 405,
  };
  const { client, uploads } = await adminFixture(t, input, fault);
  await stagePackage(root, client, true);
  assert.equal(uploads.size, 2);
  // Upload receipts and saved content define success, without reading back media.
  uploads.clear();
  await verifyStaged(root, client);
  const final = await runFaultCLI([
    "finalize-check",
    "--package",
    root,
    "--source",
    join(root, "source.json"),
    "--admin-url",
    client.base,
  ]).done;
  assert.equal(final.code, 0, final.stderr);
  assert.equal(fault.remaining, 1, "media read endpoints are never requested");

  const registryPath = join(root, "registry.json");
  const registry = JSON.parse(await readFile(registryPath, "utf8"));
  delete registry.uploads[input.documents[1]!.id];
  await writeFile(registryPath, JSON.stringify(registry));
  await assert.rejects(
    verifyStaged(root, client),
    /Missing or invalid resource upload receipt/,
  );
});

test("legacy inline-image creation receipts resume and receive permission upgrades without rewriting content", async (t) => {
  for (const type of ["markdown", "document"])
    for (const status of ["staged_unpublished", "imported"])
      for (const linked of [
        false,
        true,
        "lost-backfill",
        "lost-creation",
        "lost-registry",
      ] as const)
        await t.test(`${type}: ${status}, links=${linked}`, async (child) => {
          const root = await fixture(child),
            input = source();
          const p = input.projects[0]!,
            d = input.documents[1]!,
            other = input.documents[2]!;
          const hasLinks = linked === true || linked === "lost-backfill";
          const lostCreation =
            linked === "lost-creation" || linked === "lost-registry";
          input.projects = [p];
          input.documents = hasLinks ? [d, other] : [d];
          d.parent_id = null;
          other.project_id = p.id;
          const png = Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
            "base64",
          );
          const image = randomUUID();
          input.assets = {
            [image]: {
              mime: "image/png",
              data: png.toString("base64"),
              sha256: digest(png),
            },
          };
          d.document_type = type;
          let inline: string;
          if (type === "document") {
            const y = new Y.Doc(),
              picture = new Y.XmlElement("documentImage");
            picture.setAttribute("fileId", image);
            picture.setAttribute("alt", "原图");
            y.getXmlFragment("body").insert(0, [picture]);
            const state = Y.encodeStateAsUpdate(y);
            y.destroy();
            delete d.markdown;
            d.state = Buffer.from(state).toString("base64");
            d.source_state_sha256 = digest(state);
            inline = richSnapshotMarkdown(
              { state: d.state, source_state_sha256: d.source_state_sha256 },
              input.assets,
            ).toString();
          } else
            inline = `![原图](data:image/png;base64,${png.toString("base64")})\n`;
          if (hasLinks) inline += `\n[个人](/documents/markdown/${other.id})\n`;
          if (type === "markdown") d.markdown = inline;
          const manifest = await exportPackage(input, root);
          delete manifest.resource_workflow;
          // Reproduce the old exporter's inline artifact and immutable digest.
          const entry = manifest.documents.find((e) => e.id === d.id)!;
          await writeFile(join(root, entry.artifact!), inline);
          entry.sha256 = digest(inline);
          await writeFile(
            join(root, "manifest.json"),
            JSON.stringify(manifest),
          );
          const { client, resources, uploads, methods } = await adminFixture(
            child,
            input,
            {
              method: "NEVER",
              route: /never/,
              remaining: 0,
            },
          );
          const mappings: Record<string, any> = {};
          const create = async (
            identity: string,
            endpoint: string,
            body: any,
          ) => {
            const result = await client.request(
              "POST",
              endpoint,
              body,
              digest(`${input.instance}|${identity}|${client.base}`),
            );
            mappings[identity] = {
              id: result.id,
              owner_sub: result.owner_sub,
              creator_sub: result.creator_sub,
              request_sha256: digest(JSON.stringify(body)),
              web_url: result.web_url,
            };
            return result;
          };
          const kb = await create(`project:${p.id}`, "folders", {
            type: "knowledge_base",
            title: p.title,
            owner_sub: p.owner_sub,
          });
          for (const doc of input.documents)
            await create(
              `document:${doc.id}`,
              doc.document_type === "document" ? "documents" : "markdown",
              {
                owner_sub: doc.creator_sub,
                title: doc.title,
                folder_id: kb.id,
                markdown: doc === d ? (hasLinks ? "" : inline) : doc.markdown,
              },
            );
          const expected = rewriteDocumentReferences(
            inline,
            Object.fromEntries(
              input.documents.map((doc) => [
                doc.id,
                mappings[`document:${doc.id}`].web_url,
              ]),
            ),
          );
          if (hasLinks) {
            const receipt = mappings[`document:${d.id}`];
            await client.request("PUT", `documents/${receipt.id}/content`, {
              version: 0,
              content: { format: "markdown", value: expected },
            });
            if (linked !== "lost-backfill")
              receipt.content_sha256 = digest(expected);
          }
          const registry: any = {
            version: 1,
            instance: input.instance,
            target: client.base,
            status,
            resources: { ...mappings },
          };
          if (status === "imported") {
            const body = {
              permission_mode: "restricted",
              grants: p.groups.map((id) => ({
                principal_type: "group",
                principal_id: id,
                role: "editor",
              })),
            };
            await client.request("PUT", `folders/${kb.id}/permissions`, body);
            registry.grants = { [p.id]: digest(JSON.stringify(body)) };
          }
          if (lostCreation) delete registry.resources["document:" + d.id];
          if (linked !== "lost-registry") {
            await writeFile(
              join(root, "registry.json"),
              JSON.stringify(registry),
            );
          }
          if (!lostCreation) await verifyStaged(root, client);
          const posts = methods.filter((m) => m === "POST").length;
          const puts = methods.filter((m) => m === "PUT").length;
          await stagePackage(root, client, false);
          assert.equal(methods.filter((m) => m === "PUT").length, puts);
          await stagePackage(root, client, true);
          assert.equal(
            methods.filter((m) => m === "POST").length,
            posts + (linked === "lost-registry" ? 2 : lostCreation ? 1 : 0),
          );
          assert.equal(
            uploads.size,
            0,
            "legacy inline images do not switch to a new upload plan",
          );
          const receipt = mappings[`document:${d.id}`],
            remote = resources.get(receipt.id)!;
          assert.equal(remote.value, expected);
          assert.deepEqual(remote.permissions, {
            permission_mode: "inherit",
            grants: p.groups.map((id) => ({
              principal_type: "group",
              principal_id: id,
              role: "admin",
            })),
          });
          const resumed = JSON.parse(
            await readFile(join(root, "registry.json"), "utf8"),
          );
          assert.equal(
            resumed.resources[`document:${d.id}`].request_sha256,
            receipt.request_sha256,
          );
          await verifyStaged(root, client);
          const final = await runFaultCLI([
            "finalize-check",
            "--package",
            root,
            "--source",
            join(root, "source.json"),
            "--admin-url",
            client.base,
          ]).done;
          assert.equal(final.code, 0, final.stderr);
          remote.value = expected.replace(
            png.toString("base64"),
            Buffer.from("corrupt image").toString("base64"),
          );
          await assert.rejects(verifyStaged(root, client), /content conflict/);
        });
});

test("missing receipts also recover empty creations from marked and unmarked upload packages", async (t) => {
  for (const marked of [true, false])
    await t.test(`marked=${marked}`, async (child) => {
      const input = source(),
        root = await fixture(child);
      const project = input.projects[1]!,
        d = input.documents[2]!;
      input.projects = [project];
      input.documents = [d];
      const png = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
        "base64",
      );
      d.markdown = `![image](data:image/png;base64,${png.toString("base64")})`;
      const manifest = await exportPackage(input, root);
      if (!marked) {
        delete manifest.resource_workflow;
        await writeFile(join(root, "manifest.json"), JSON.stringify(manifest));
      }
      const { client, resources, uploads } = await adminFixture(child, input, {
        method: "NEVER",
        route: /never/,
        remaining: 0,
      });
      const created = await client.request(
        "POST",
        "markdown",
        {
          owner_sub: d.creator_sub,
          title: d.title,
          folder_id: "default",
          markdown: "",
        },
        digest(`${input.instance}|document:${d.id}|${client.base}`),
      );
      await stagePackage(root, client, true);
      assert.equal(resources.size, 1);
      assert.equal(uploads.size, 1);
      const registry = JSON.parse(
        await readFile(join(root, "registry.json"), "utf8"),
      );
      assert.equal(registry.resources[`document:${d.id}`].id, created.id);
      assert.equal(
        registry.resources[`document:${d.id}`].request_sha256,
        digest(
          JSON.stringify({
            owner_sub: d.creator_sub,
            title: d.title,
            folder_id: "default",
            markdown: "",
          }),
        ),
      );
      assert.ok(
        resources.get(created.id).value.includes([...uploads.values()][0].href),
      );
      await verifyStaged(root, client);
      await stagePackage(root, client, true);
      assert.equal(resources.size, 1);
    });
});

test("binary Markdown discovery hydrates its exclusive image and attachment references before export", async (t) => {
  const { input, image, file, png, attachment } = resourceSource(),
    root = await fixture(t);
  const incoming = join(root, "..", "incoming");
  await mkdir(join(incoming, "blobs"), { recursive: true });
  input.binary_storage = "files-v1";
  const d = input.documents[1]!,
    inert = randomUUID();
  delete d.state;
  delete d.source_state_sha256;
  delete d.markdown;
  d.engine = "";
  d.document_type = "markdown";
  d.format = "md";
  const markdown =
    "![`a]b`](attachment:" +
    image +
    ")\n\n[report.bin][report]\n\n[report]: attachment:" +
    file +
    "\n\n`![inert](attachment:" +
    inert +
    ")`";
  const bytes = Buffer.from(markdown);
  d.binary = {
    path: "blobs/" + digest(bytes),
    size: bytes.length,
    sha256: digest(bytes),
  };
  await writeFile(join(incoming, d.binary.path), bytes, { mode: 0o600 });
  // This is the Go discovery phase, before it hydrates any temporary resources.
  const assets = input.assets!;
  delete input.assets;
  const sourcePath = join(incoming, "source.json");
  await writeFile(sourcePath, JSON.stringify(input), { mode: 0o600 });
  const discovery = await runFaultCLI([
    "resource-ids",
    "--source",
    sourcePath,
    "--package",
    root,
  ]).done;
  assert.equal(discovery.code, 0, discovery.stderr);
  assert.deepEqual(JSON.parse(discovery.stdout), [image, file].sort());
  assert.deepEqual(await resourceIDs(input, incoming), [image, file].sort());
  await assert.rejects(resourceIDs(input), /Source file directory required/);
  input.assets = {};
  for (const id of [image, file]) {
    const asset = assets[id]!;
    assert.ok(asset.data);
    const data = Buffer.from(asset.data, "base64"),
      ref = {
        path: "blobs/" + asset.sha256,
        size: data.length,
        sha256: asset.sha256,
      };
    await writeFile(join(incoming, ref.path), data, { mode: 0o600 });
    input.assets[id] = { mime: asset.mime, sha256: asset.sha256, file: ref };
  }
  await exportPackage(input, root, incoming);
  assert.deepEqual(await checkPackage(root), []);
  const { client, resources, uploads } = await adminFixture(t, input, {
    method: "NEVER",
    route: /never/,
    remaining: 0,
  });
  await stagePackage(root, client, true);
  assert.equal(uploads.size, 2);
  const remote = [...resources.values()].find((r) => r.title === d.title)!;
  assert.equal(remote.type, "markdown");
  for (const upload of uploads.values()) {
    assert.deepEqual(
      upload.bytes,
      upload.href.includes("/images/") ? png : attachment,
    );
    assert.ok(remote.value.includes(upload.href));
  }
  assert.ok(remote.value.includes("`![inert](attachment:" + inert + ")`"));
  await verifyStaged(root, client);
  const final = await runFaultCLI([
    "finalize-check",
    "--source",
    join(root, "source.json"),
    "--package",
    root,
    "--admin-url",
    client.base,
  ]).done;
  assert.equal(final.code, 0, final.stderr);
  for (const binary of [
    { ...d.binary, path: "../outside" },
    { ...d.binary, size: d.binary.size + 1 },
    { ...d.binary, sha256: "c".repeat(64) },
    { ...d.binary, path: "missing" },
    { ...d.binary, size: 400 * 1024 * 1024 },
  ]) {
    await assert.rejects(
      resourceIDs({ ...input, documents: [{ ...d, binary }] }, incoming),
    );
  }
  await writeFile(join(incoming, d.binary.path), "corrupt");
  await assert.rejects(resourceIDs(input, incoming), /mismatch/);
});

test("file-backed rich images, attachments and Office files preserve types and resume receipts", async (t) => {
  const { input, image, file, png, attachment } = resourceSource(),
    root = await fixture(t);
  const incoming = join(root, "..", "incoming");
  await mkdir(join(incoming, "blobs"), { recursive: true });
  input.binary_storage = "files-v1";
  for (const [key, asset] of Object.entries(input.assets!)) {
    assert.ok(asset.data);
    const bytes = Buffer.from(asset.data, "base64"),
      ref = {
        path: "blobs/" + asset.sha256,
        size: bytes.length,
        sha256: asset.sha256,
      };
    await writeFile(join(incoming, ref.path), bytes, { mode: 0o600 });
    input.assets![key] = { mime: asset.mime, sha256: asset.sha256, file: ref };
  }
  const office = input.documents[2]!,
    officeBytes = Buffer.from("Office original bytes");
  delete office.markdown;
  office.document_type = "document";
  office.format = "docx";
  office.binary = {
    path: "blobs/" + digest(officeBytes),
    size: officeBytes.length,
    sha256: digest(officeBytes),
  };
  await writeFile(join(incoming, office.binary.path), officeBytes, {
    mode: 0o600,
  });
  await exportPackage(input, root, incoming);
  const saved = await readFile(join(root, "source.json"), "utf8");
  assert.equal(saved.includes('"data":'), false);
  assert.equal(JSON.parse(saved).binary_storage, "files-v1");
  const { client, resources, uploads } = await adminFixture(t, input, {
    method: "POST",
    route: /images$/,
    remaining: 1,
    after: true,
  });
  await assert.rejects(stagePackage(root, client, true));
  await stagePackage(root, client, true);
  assert.equal(uploads.size, 2);
  assert.deepEqual(
    [...uploads.values()].find((r) => r.href.includes("/images/")).bytes,
    png,
  );
  assert.deepEqual(
    [...uploads.values()].find((r) => r.href.includes("/attachments/")).bytes,
    attachment,
  );
  const officeTarget = [...resources.values()].find((r) => r.type === "word")!;
  assert.deepEqual(officeTarget.bytes, officeBytes);
  await verifyStaged(root, client);
  const manifest = await loadPackage(root),
    entry = manifest.documents.find((d) => d.id === office.id)!;
  assert.equal(entry.artifact, office.binary.path);
  assert.equal((await stat(join(root, entry.artifact!))).mode & 0o777, 0o600);
  const before = JSON.parse(
    await readFile(join(root, "registry.json"), "utf8"),
  );
  await stagePackage(root, client, true);
  assert.equal(await readFile(join(root, "source.json"), "utf8"), saved);
  assert.deepEqual(
    JSON.parse(await readFile(join(root, "registry.json"), "utf8")),
    before,
  );
  assert.ok(before.uploads[input.documents[1]!.id][image]);
  assert.ok(before.uploads[input.documents[1]!.id][file]);
  for (const command of ["import-check", "finalize-check"]) {
    const result = await runFaultCLI([
      command,
      "--package",
      root,
      "--source",
      join(root, "source.json"),
      "--admin-url",
      client.base,
    ]).done;
    assert.equal(result.code, 0, result.stderr);
  }
});

test("lost media upload and content acknowledgements resume without duplicate uploads", async (t) => {
  for (const phase of ["images", "attachments", "content"])
    await t.test(phase, async (child) => {
      const { input } = resourceSource(),
        root = await fixture(child);
      await exportPackage(input, root);
      const { client, uploads } = await adminFixture(child, input, {
        method: phase === "content" ? "PUT" : "POST",
        route: new RegExp(`/${phase}$`),
        remaining: 1,
        after: true,
      });
      await assert.rejects(stagePackage(root, client, true));
      assert.equal((await stagePackage(root, client, true)).status, "imported");
      assert.equal(uploads.size, 2);
      await verifyStaged(root, client);
    });
});

test("preflight refuses missing or unpackaged external resources before any target writes", async (t) => {
  for (const scenario of ["missing", "external"])
    await t.test(scenario, async (child) => {
      const { input, image } = resourceSource(),
        root = await fixture(child);
      if (scenario === "missing") delete input.assets![image];
      if (scenario === "external")
        input.documents[2]!.markdown = "![外图](https://old.invalid/image.png)";
      await exportPackage(input, root);
      const { client, resources, uploads } = await adminFixture(child, input);
      await assert.rejects(
        stagePackage(root, client, true),
        /Preflight blocked/,
      );
      assert.equal(resources.size, 0);
      assert.equal(uploads.size, 0);
    });
});

test("original Office files are uploaded as binary and downloaded for byte verification", async (t) => {
  const input = source(),
    root = await fixture(t),
    d = input.documents[1]!;
  delete d.markdown;
  d.file = Buffer.from("original office bytes\x00\xff", "latin1").toString(
    "base64",
  );
  d.format = "docx";
  d.document_type = "document";
  await exportPackage(input, root);
  assert.deepEqual(await checkPackage(root), []);
  const { client, resources } = await adminFixture(t, input, {
    method: "POST",
    route: /^documents\/upload$/,
    remaining: 1,
    after: true,
  });
  await assert.rejects(stagePackage(root, client, true));
  await stagePackage(root, client, true);
  const uploaded = [...resources.values()].find((r) => r.type === "word");
  assert.equal(uploaded.title, d.title + ".docx");
  assert.deepEqual(uploaded.bytes, Buffer.from(d.file, "base64"));
  await stagePackage(root, client, true);
  assert.equal(resources.size, 4);
  uploaded.bytes = Buffer.from("changed");
  await assert.rejects(verifyStaged(root, client), /binary content conflict/);
});

test("Markdown creation, resource upload and versioned content backfill resume with exact bytes", async (t) => {
  for (const phase of ["create", "images", "attachments", "content"]) {
    await t.test(phase, async (child) => {
      const { input, image, file, png, attachment } = resourceSource(),
        root = await fixture(child);
      const doc = input.documents[1]!;
      delete doc.state;
      delete doc.source_state_sha256;
      doc.document_type = "markdown";
      doc.engine = "";
      doc.markdown = `# 原文\n\n![图](attachment:${image})\n\n[报告.bin](attachment:${file})\n\n[个人](/documents/markdown/${input.documents[2]!.id})\n\n![重复图](attachment:${image})\n`;
      await exportPackage(input, root);
      assert.deepEqual(await checkPackage(root), []);
      const { client, resources, uploads } = await adminFixture(child, input, {
        method: phase === "content" ? "PUT" : "POST",
        route: phase === "create" ? /^markdown$/ : new RegExp(`/${phase}$`),
        remaining: 1,
        after: true,
      });
      await assert.rejects(stagePackage(root, client, true));
      assert.equal((await stagePackage(root, client, true)).status, "imported");
      const imported = [...resources.values()].find(
        (r) => r.title === doc.title,
      )!;
      assert.equal(imported.type, "markdown");
      assert.equal(imported.version, 1);
      assert.equal(uploads.size, 2);
      const picture = [...uploads.values()].find((r) =>
        r.href.includes("/images/"),
      )!;
      const report = [...uploads.values()].find((r) =>
        r.href.includes("/attachments/"),
      )!;
      assert.deepEqual(picture.bytes, png);
      assert.deepEqual(report.bytes, attachment);
      const personal = [...resources.values()].find(
        (r) => r.title === input.documents[2]!.title,
      )!;
      assert.equal(
        imported.value,
        `# 原文\n\n![图](${picture.href})\n\n[报告.bin](${report.href})\n\n[个人](${personal.web_url})\n\n![重复图](${picture.href})\n`,
      );
      await verifyStaged(root, client);
      await stagePackage(root, client, true);
      assert.equal(uploads.size, 2);
      assert.equal(imported.version, 1);
      imported.value = "远端新编辑";
      imported.version++;
      await assert.rejects(
        stagePackage(root, client, true),
        /content conflict/,
      );
      assert.equal(imported.value, "远端新编辑");
    });
  }
});

test("modern image formats pass migration preflight without changing original bytes", async (t) => {
  for (const mime of ["image/webp", "image/avif"])
    await t.test(mime, async (child) => {
      const { input, image, png } = resourceSource(),
        root = await fixture(child);
      // This test covers the migration adapter; actual format decoding is covered
      // by the real MagicDoc integration with generated WebP and AVIF fixtures.
      input.assets![image]!.mime = mime;
      await exportPackage(input, root);
      assert.deepEqual(await checkPackage(root), []);
      const { client, uploads } = await adminFixture(child, input, {
        method: "NEVER",
        route: /never/,
        remaining: 0,
      });
      await stagePackage(root, client, true);
      assert.deepEqual(
        [...uploads.values()].find((r) => r.href.includes("/images/"))!.bytes,
        png,
      );
    });
});
