import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkedFile, type BinaryFile } from "./binary-files.js";
import {
  AdminClient,
  checkPackage,
  digest,
  exportPackage,
  stagePackage,
  verifyStaged,
  type Source,
} from "./migration.js";

function source(): Source {
  const owner = randomUUID(),
    project = randomUUID();
  return {
    version: 1,
    binary_storage: "files-v1",
    instance: randomUUID(),
    evidence: { revision: 1 },
    projects: [
      {
        id: project,
        title: "personal",
        owner_sub: owner,
        personal: true,
        groups: [],
      },
    ],
    documents: [
      {
        id: randomUUID(),
        project_id: project,
        parent_id: null,
        kind: "document",
        title: "files",
        creator_sub: owner,
        document_type: "markdown",
        engine: "",
        blockers: [],
        markdown: "",
      },
    ],
  };
}
async function blob(root: string, bytes: Buffer): Promise<BinaryFile> {
  const sha256 = digest(bytes),
    path = "blobs/" + sha256;
  await mkdir(join(root, "blobs"), { recursive: true, mode: 0o700 });
  await writeFile(join(root, path), bytes, { mode: 0o600 });
  return { path, size: bytes.length, sha256 };
}

test("400 MiB attachment exports and retries a streamed multipart upload with bounded memory", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "migration-large-files-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = source(),
    incoming = join(root, "incoming"),
    output = join(root, "package");
  await mkdir(join(incoming, "blobs"), { recursive: true });
  const size = 400 * 1024 * 1024,
    temporary = join(incoming, "large");
  const f = await open(temporary, "wx", 0o600);
  await f.truncate(size);
  await f.close();
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(temporary)) hash.update(chunk);
  const sha256 = hash.digest("hex"),
    ref = { path: "blobs/" + sha256, size, sha256 };
  await rename(temporary, join(incoming, ref.path));
  const key = "https://files.example/download?token=offline";
  input.documents[0]!.markdown = "[report.bin](" + key + ")";
  input.assets = {
    [key]: { mime: "application/octet-stream", sha256, file: ref },
  };
  const baseline = process.memoryUsage().rss;
  let peak = baseline;
  const sample = setInterval(
    () => (peak = Math.max(peak, process.memoryUsage().rss)),
    10,
  );
  t.after(() => clearInterval(sample));
  await exportPackage(input, output, incoming);
  const metadata = await readFile(join(output, "source.json"), "utf8");
  assert.ok(Buffer.byteLength(metadata) < 4096);
  assert.equal(metadata.includes('"data"'), false);
  assert.deepEqual(await checkPackage(output), []);
  const documentID = "a".repeat(32),
    resourceID = "b".repeat(32),
    href = "/studio/api/documents/" + documentID + "/attachments/" + resourceID;
  let doc: any,
    uploads = 0,
    uploaded = false,
    uploadKey = "";
  let current = "";
  const server = createServer(async (req, res) => {
    const reply = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    try {
      const url = new URL(req.url!, "http://localhost"),
        route = url.pathname.replace("/admin/v1/", "");
      if (
        req.method === "POST" &&
        route === `documents/${documentID}/attachments`
      ) {
        uploads++;
        const boundary = String(req.headers["content-type"]).split(
          "boundary=",
        )[1]!;
        const footer = Buffer.from("\r\n--" + boundary + "--\r\n");
        let header = Buffer.alloc(0),
          tail = Buffer.alloc(0),
          began = false,
          received = 0;
        const digest = createHash("sha256");
        for await (const part of req) {
          let chunk = Buffer.from(part);
          if (!began) {
            header = Buffer.concat([header, chunk]);
            const at = header.indexOf("\r\n\r\n");
            if (at < 0) {
              assert.ok(header.length < 65536);
              continue;
            }
            chunk = header.subarray(at + 4);
            began = true;
          }
          tail = Buffer.concat([tail, chunk]);
          if (tail.length > footer.length) {
            const count = tail.length - footer.length;
            digest.update(tail.subarray(0, count));
            received += count;
            tail = Buffer.from(tail.subarray(count));
          }
        }
        assert.ok(began);
        assert.deepEqual(tail, footer);
        assert.equal(received, size);
        assert.equal(digest.digest("hex"), sha256);
        if (uploaded) assert.equal(req.headers["idempotency-key"], uploadKey);
        uploadKey = String(req.headers["idempotency-key"]);
        uploaded = true;
        if (uploads === 1) {
          req.socket.destroy();
          return;
        }
        reply(201, {
          id: resourceID,
          href,
          url: "https://docs.example" + href,
          size,
        });
        return;
      }
      if (req.method === "POST" && route === "markdown") {
        let data = "";
        for await (const chunk of req) data += chunk;
        const body = JSON.parse(data);
        doc = {
          id: documentID,
          type: "markdown",
          title: body.title,
          owner_sub: body.owner_sub,
          creator_sub: body.owner_sub,
          parent_id: "default",
          web_url: "https://docs.example/studio/docs/" + documentID,
        };
        assert.equal(body.markdown, "");
        reply(201, doc);
        return;
      }
      if (
        req.method === "GET" &&
        route.startsWith("folders/default/children")
      ) {
        reply(200, { items: [doc], has_more: false });
        return;
      }
      if (route === `documents/${documentID}/content`) {
        if (req.method === "PUT") {
          let data = "";
          for await (const chunk of req) data += chunk;
          current = JSON.parse(data).content.value;
          reply(200, { id: documentID, version: 1 });
          return;
        }
        reply(200, {
          format: "markdown",
          value: current,
          version: current ? 1 : 0,
        });
        return;
      }
      reply(404, { error: "unsupported" });
    } catch (error) {
      t.diagnostic(String(error));
      reply(500, {});
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise<void>((r) => server.close(() => r())));
  const client = new AdminClient(
    "http://127.0.0.1:" + (server.address() as { port: number }).port,
  );
  await assert.rejects(stagePackage(output, client, true));
  await stagePackage(output, client, true);
  assert.equal(uploads, 2);
  assert.ok(current.includes(href));
  await verifyStaged(output, client);
  const registry = JSON.parse(
    await readFile(join(output, "registry.json"), "utf8"),
  );
  assert.equal(registry.status, "imported");
  assert.ok((await stat(join(output, ref.path))).size === size);
  clearInterval(sample);
  peak = Math.max(peak, process.memoryUsage().rss);
  assert.ok(
    peak - baseline < 200 * 1024 * 1024,
    "must not buffer the complete 400 MiB attachment",
  );
  t.diagnostic(
    JSON.stringify({
      attachment_bytes: size,
      source_json_bytes: Buffer.byteLength(metadata),
      rss_growth_bytes: peak - baseline,
      uploads,
    }),
  );
});

test("file references reject missing, corrupted and escaping files before creating target resources", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "migration-file-validation-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = source(),
    incoming = join(root, "incoming");
  await mkdir(incoming);
  const ref = await blob(incoming, Buffer.from("original"));
  input.assets = {
    "images/example.png": { mime: "image/png", sha256: ref.sha256, file: ref },
  };
  input.documents[0]!.markdown = "![example](images/example.png)";
  const outside = join(root, "outside");
  await writeFile(outside, "original");
  await symlink(outside, join(incoming, "link"));
  for (const bad of [
    { ...ref, path: "../outside" },
    { ...ref, path: "link" },
    { ...ref, path: "missing" },
    { ...ref, size: 99 },
    { ...ref, sha256: "c".repeat(64) },
  ]) {
    await assert.rejects(checkedFile(incoming, bad));
  }
  const output = join(root, "package");
  await exportPackage(input, output, incoming);
  await writeFile(join(output, ref.path), "modified");
  let writes = 0;
  const client = {
    base: "https://docs.example",
    request: () => {
      writes++;
      throw new Error("no writes");
    },
  } as unknown as AdminClient;
  await assert.rejects(stagePackage(output, client, true), /mismatch/);
  assert.equal(writes, 0);
});
