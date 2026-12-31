import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID, createHash } from "node:crypto";
import * as Y from "yjs";
import { Document, Packer, Paragraph, ImageRun } from "docx";
import { createServer } from "node:http";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { exportPackage, stagePackage, verifyStaged, AdminClient } from "../dist/migration.js";
// Run only against a disposable MagicDoc admin instance and isolated database.
// This creates test documents and does not delete them; discard the test DB.
const adminURL = process.env.MAGICDOC_MIGRATION_ISOLATED_ADMIN_URL;
if (!adminURL)
  throw new Error(
    "Set MAGICDOC_MIGRATION_ISOLATED_ADMIN_URL to a disposable admin service",
  );
const owner = randomUUID(),
  project = randomUUID(),
  creator = randomUUID(),
  group = randomUUID();
const y = new Y.Doc();
const node = (name, attrs, children) => {
  const e = new Y.XmlElement(name);
  for (const [k, v] of Object.entries(attrs ?? {})) e.setAttribute(k, v);
  if (children) e.insert(0, children);
  return e;
};
const text = (s, attrs) => {
  const t = new Y.XmlText();
  t.insert(0, s, attrs);
  return t;
};
y.getXmlFragment("body").insert(0, [
  node("heading", { level: 2 }, [text("标题")]),
  node("paragraph", {}, [
    text("粗体", { bold: {} }),
    text(" 普通正文"),
    text("链接", { link: { href: "https://example.com/a" } }),
  ]),
  node("bulletList", {}, [
    node("listItem", {}, [node("paragraph", {}, [text("事项")])]),
  ]),
]);
const imageID = randomUUID(), attachmentID = randomUUID();
y.getXmlFragment("body").push([
  node("documentImage", { fileId: imageID, alt: "内嵌图" }, []),
  node("paragraph", {}, [text("附件.bin", { link: { href: `attachment:${attachmentID}` } })]),
  node("table", {}, [
    node("tableRow", {}, [
      node("tableHeader", { colspan: 2, rowspan: 1 }, [
        node("paragraph", {}, [text("合并标题")]),
      ]),
    ]),
    node("tableRow", {}, [
      node("tableCell", {}, [node("paragraph", {}, [text("左")])]),
      node("tableCell", {}, [node("paragraph", {}, [text("右")])]),
    ]),
  ]),
]);
const bytes = Buffer.from(Y.encodeStateAsUpdate(y));
y.destroy();
const source = {
  version: 1,
  instance: randomUUID(),
  evidence: { isolated: true },
  projects: [
    {
      id: project,
      title: "富文本迁移验收",
      owner_sub: owner,
      personal: false,
      groups: [group],
    },
  ],
  documents: [
    {
      id: randomUUID(),
      project_id: project,
      parent_id: null,
      kind: "document",
      title: "富文档",
      creator_sub: creator,
      document_type: "document",
      engine: "yjs",
      state: bytes.toString("base64"),
      source_state_sha256: createHash("sha256").update(bytes).digest("hex"),
      blockers: [],
    },
  ],
};
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
  "base64",
);
const attachmentBytes = Buffer.from("attachment bytes\x00\xff", "latin1");
source.assets = {
  [attachmentID]: { mime: "application/octet-stream", data: attachmentBytes.toString("base64"), sha256: createHash("sha256").update(attachmentBytes).digest("hex") },
  [imageID]: {
    mime: "image/png",
    data: png.toString("base64"),
    sha256: createHash("sha256").update(png).digest("hex"),
  },
};
const personal = randomUUID(),
  a = randomUUID(),
  b = randomUUID();
source.projects.push({
  id: personal,
  title: "个人空间",
  owner_sub: owner,
  personal: true,
  groups: [],
});
source.documents.push(
  {
    id: a,
    project_id: project,
    parent_id: null,
    kind: "document",
    title: "同名迁移文档",
    creator_sub: creator,
    document_type: "markdown",
    engine: "",
    markdown: `# Markdown 原文\n\n![图](attachment:${imageID})\n\n[附件.bin](attachment:${attachmentID})\n\n[个人](/documents/markdown/${b}?token=old-secret)\n\n![重复图](attachment:${imageID})\n`,
    blockers: [],
  },
  {
    id: b,
    project_id: personal,
    parent_id: null,
    kind: "document",
    title: "同名迁移文档",
    creator_sub: owner,
    document_type: "markdown",
    engine: "",
    markdown: `[项目](/documents/markdown/${a})`,
    blockers: [],
  },
);
// Optional only for running this script manually; the acceptance harness always
// generates both formats using MagicDoc's own image codecs in a temporary file.
const modernFixtures = process.env.MIGRATION_MEDIA_FIXTURES
  ? JSON.parse(await readFile(process.env.MIGRATION_MEDIA_FIXTURES, "utf8")) : {};
for (const [format, data] of Object.entries(modernFixtures)) {
  assert.ok(["webp", "avif"].includes(format));
  const id = randomUUID();
  source.assets[id] = { mime: `image/${format}`, data, sha256: createHash("sha256").update(Buffer.from(data, "base64")).digest("hex") };
  source.documents[1].markdown += `\n![${format}](attachment:${id})\n`;
}
const dir = await mkdtemp(join(tmpdir(), "magicdoc-rich-"));
try {
  const root = join(dir, "package");
  const m = await exportPackage(source, root);
  const client = new AdminClient(adminURL);
  const first = await stagePackage(root, client, true),
    second = await stagePackage(root, client, true);
  assert.equal(first.status, "imported");
  assert.equal(first.resources, 4);
  assert.deepEqual(first, second);
  const registry = JSON.parse(
    await readFile(join(root, "registry.json"), "utf8"),
  );
  const rich = await client.request(
    "GET",
    `documents/${registry.resources[`document:${source.documents[0].id}`].id}/content`,
  );
  assert.equal(rich.format, "tiptap");
  const richID = registry.resources[`document:${source.documents[0].id}`].id;
  assert.ok(JSON.stringify(rich.value).includes(`/studio/api/documents/${richID}/images/`));
  assert.ok(JSON.stringify(rich.value).includes(`/studio/api/documents/${richID}/attachments/`));
  assert.ok(!JSON.stringify(rich.value).includes("data:image"));
  assert.equal(Object.keys(registry.uploads[source.documents[0].id]).length, 2);
  const markdownID = registry.resources[`document:${a}`].id;
  const markdownContent = await client.request("GET", `documents/${markdownID}/content`);
  assert.equal(markdownContent.format, "markdown");
  assert.equal(markdownContent.version, 1);
  const pictureHref = registry.uploads[a][imageID].href;
  const fileHref = registry.uploads[a][attachmentID].href;
  assert.ok(markdownContent.value.startsWith(`# Markdown 原文\n\n![图](${pictureHref})\n\n[附件.bin](${fileHref})`));
  assert.equal(markdownContent.value.split(pictureHref).length - 1, 2);
  assert.ok(markdownContent.value.includes(`[个人](${registry.resources[`document:${b}`].web_url})`));
  assert.ok(!markdownContent.value.includes("attachment:") && !markdownContent.value.includes("data:image"));
  assert.equal(Object.keys(registry.uploads[a]).length, 2 + Object.keys(modernFixtures).length);
  assert.ok(JSON.stringify(rich.value).includes("合并标题"));
  const finalize = JSON.parse(
    execFileSync(
      process.execPath,
      [
        fileURLToPath(new URL("../dist/migrate-cli.js", import.meta.url)),
        "finalize-check",
        "--package",
        root,
        "--source",
        join(root, "source.json"),
        "--admin-url",
        adminURL,
      ],
      { encoding: "utf8" },
    ),
  );
  assert.equal(finalize.target, client.base);
  assert.equal(finalize.projects.length, 2);
  if (process.env.MIGRATION_ACCEPTANCE_RECEIPT) await writeFile(process.env.MIGRATION_ACCEPTANCE_RECEIPT, JSON.stringify({
    identity: { owner, creator, group }, resources: registry.resources,
    media: [source.documents[0].id, a].flatMap(id => Object.entries(registry.uploads[id]).map(([key, r]) => ({
      href: r.href, sha256: source.assets[key].sha256,
    }))),
  }), { mode: 0o600 });
  // A separate package keeps the authorization receipt above stable while
  // exercising independent owners, roots, empty resources and deep ordering.
  const owner2 = randomUUID(), group2 = randomUUID();
  const shared2 = randomUUID(), emptyProject = randomUUID(), personal2 = randomUUID();
  const folder = randomUUID(), nested = randomUUID(), personalFolder = randomUUID();
  const matrix = {
    version: 1, instance: randomUUID(), evidence: { isolated: true },
    projects: [
      { id: shared2, title: "无群项目 😀", owner_sub: owner2, personal: false, groups: [] },
      { id: emptyProject, title: "空项目", owner_sub: owner2, personal: false, groups: [group, group2] },
      { id: personal2, title: "另一人的空间", owner_sub: owner2, personal: true, groups: [] },
    ],
    documents: [],
  };
  const folderDoc = (id, project_id, parent_id, title) => ({
    id, project_id, parent_id, title, kind: "folder", creator_sub: owner2,
    document_type: "", engine: "", blockers: [],
  });
  const markdownDoc = (project_id, parent_id, markdown) => ({
    id: randomUUID(), project_id, parent_id, title: "空白与 Unicode 😀",
    kind: "document", creator_sub: owner2, document_type: "markdown",
    engine: "", markdown, blockers: [],
  });
  // Deliberately put children before parents to verify topological creation.
  matrix.documents.push(
    markdownDoc(shared2, nested, ""),
    folderDoc(nested, shared2, folder, "二级目录"),
    folderDoc(folder, shared2, null, "一级目录"),
    markdownDoc(personal2, personalFolder, "# 中文 😀\n\n保留正文"),
    folderDoc(personalFolder, personal2, null, "个人目录"),
    folderDoc(randomUUID(), shared2, null, "空目录"),
  );
  const matrixRoot = join(dir, "matrix");
  await exportPackage(matrix, matrixRoot);
  const matrixFirst = await stagePackage(matrixRoot, client, true);
  assert.equal(matrixFirst.status, "imported");
  assert.equal(matrixFirst.resources, 8);
  await verifyStaged(matrixRoot, client);
  assert.deepEqual(await stagePackage(matrixRoot, client, true), matrixFirst);
  const matrixRegistry = JSON.parse(await readFile(join(matrixRoot, "registry.json"), "utf8"));
  if (process.env.MIGRATION_ACCEPTANCE_RECEIPT) {
    const path = process.env.MIGRATION_ACCEPTANCE_RECEIPT;
    const receipt = JSON.parse(await readFile(path, "utf8"));
    receipt.isolated_documents = matrix.documents.filter(d => d.kind === "document").map(d => ({
      id: matrixRegistry.resources[`document:${d.id}`].id, owner: owner2,
    }));
    await writeFile(path, JSON.stringify(receipt), { mode: 0o600 });
  }
  // Forward real requests to the disposable MagicDoc service, then discard
  // selected successful responses. This checks actual server idempotency and
  // version behavior rather than relying only on the mock admin implementation.
  let faultPhase = "create";
  const proxy = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks);
      const headers = { accept: "application/json" };
      if (req.headers["content-type"]) headers["content-type"] = req.headers["content-type"];
      if (req.headers["idempotency-key"]) headers["idempotency-key"] = req.headers["idempotency-key"];
      const upstream = await fetch(new URL(req.url, adminURL), {
        method: req.method, headers, ...(body.length ? { body } : {}),
      });
      const bytes = await upstream.text();
      const phase = faultPhase.replace("markdown-", "");
      const markdownTarget = faultPhase.startsWith("markdown-") && req.url.includes("/documents/") && !req.url.includes("/upload")
        ? (await fetch(new URL(req.url.split("/").slice(0, 5).join("/"), adminURL)).then(r => r.ok ? r.json() : {})).type === "markdown"
        : false;
      const matched = (faultPhase.startsWith("markdown-") ? markdownTarget : true) &&
        (phase === "create" ? req.method === "POST"
        : req.method === (["images", "attachments"].includes(phase) ? "POST" : "PUT") && req.url.endsWith("/" + phase));
      if (faultPhase && matched && upstream.ok) {
        faultPhase = "";
        req.socket.destroy();
        return;
      }
      res.writeHead(upstream.status, { "content-type": "application/json" });
      res.end(bytes);
    } catch (error) {
      res.writeHead(502);
      res.end(JSON.stringify({ error: "test proxy upstream failed" }));
    }
  });
  await new Promise(resolve => proxy.listen(0, "127.0.0.1", resolve));
  try {
    const recoveryRoot = join(dir, "real-fault-recovery");
    const recovery = structuredClone(source);
    recovery.instance = randomUUID();
    await exportPackage(recovery, recoveryRoot);
    const proxied = new AdminClient(`http://127.0.0.1:${proxy.address().port}`);
    for (const phase of ["create", "images", "attachments", "content", "markdown-images", "markdown-attachments", "markdown-content", "permissions"]) {
      faultPhase = phase;
      await assert.rejects(stagePackage(recoveryRoot, proxied, true));
      assert.equal(faultPhase, "", `fault not exercised: ${phase}`);
      const partial = JSON.parse(await readFile(join(recoveryRoot, "registry.json"), "utf8"));
      assert.notEqual(partial.status, "imported");
    }
    const recovered = await stagePackage(recoveryRoot, proxied, true);
    assert.equal(recovered.status, "imported");
    assert.equal(recovered.resources, 4);
    await verifyStaged(recoveryRoot, proxied);
    assert.deepEqual(await stagePackage(recoveryRoot, proxied, true), recovered);
    const mapped = JSON.parse(await readFile(join(recoveryRoot, "registry.json"), "utf8"));
    const kb = mapped.resources[`project:${project}`].id;
    const children = await proxied.request("GET", `folders/${kb}/children?limit=200`);
    assert.equal(children.items.length, 2, "lost response created duplicate project documents");
  } finally {
    proxy.closeAllConnections();
    await new Promise((resolve, reject) => proxy.close(error => error ? reject(error) : resolve()));
  }
  const officeBytes = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph({ children: [new ImageRun({ type: "png", data: png, transformation: { width: 1, height: 1 } })] })] }] }));
  const binarySource = structuredClone(source);
  binarySource.instance = randomUUID();
  binarySource.projects = [source.projects[1]];
  binarySource.documents = [{ ...source.documents[2], id: randomUUID(), title: "内嵌图片原文件", document_type: "document", markdown: undefined, file: officeBytes.toString("base64"), format: "docx" }];
  const binaryRoot = join(dir, "binary");
  await exportPackage(binarySource, binaryRoot);
  assert.equal((await stagePackage(binaryRoot, client, true)).status, "imported");
  await verifyStaged(binaryRoot, client);
  await stagePackage(binaryRoot, client, true);
  console.log(
    JSON.stringify(
      {
        result: first,
        identity: { owner, creator, group },
        resources: registry.resources,
      },
      null,
      2,
    ),
  );
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await rm(dir, { recursive: true, force: true });
}
