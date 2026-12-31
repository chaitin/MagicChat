import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { strFromU8, unzipSync } from "fflate";
import * as Y from "yjs";
import { exportSnapshot } from "./snapshot-export.js";

function snapshot(type: string, fill: (document: Y.Doc) => void) {
  const document = new Y.Doc();
  try {
    fill(document);
    const state = Buffer.from(Y.encodeStateAsUpdate(document));
    return {
      document_type: type,
      state: state.toString("base64"),
      source_state_sha256: createHash("sha256").update(state).digest("hex"),
    };
  } finally {
    document.destroy();
  }
}

const markdown = "# 标题 😀\n\n  保留空白\n\t代码\n[附件](file:attachment)\n";
const markdownSnapshot = () =>
  snapshot("markdown", (doc) => {
    doc.getText("markdown").insert(0, markdown);
  });
const richSnapshot = () =>
  snapshot("document", (doc) => {
    const paragraph = new Y.XmlElement("paragraph");
    const text = new Y.XmlText();
    text.insert(0, "富文本内容 😀");
    paragraph.insert(0, [text]);
    doc.getXmlFragment("body").insert(0, [paragraph]);
  });

test("Markdown export preserves the exact UTF-8 source", async () => {
  const result = await exportSnapshot(markdownSnapshot());
  assert.equal(result.format, "markdown");
  assert.deepEqual(Buffer.from(result.data), Buffer.from(markdown));
});

test("rich snapshots export as DOCX containing their real text", async () => {
  const result = await exportSnapshot(richSnapshot());
  assert.equal(result.format, "docx");
  assert.match(
    strFromU8(unzipSync(result.data)["word/document.xml"]!),
    /富文本内容 😀/,
  );
  assert.equal(result.report?.nodes.paragraph, 1);
});

test("corrupt, unsupported and incomplete snapshots cannot export", async () => {
  const source = markdownSnapshot();
  await assert.rejects(
    exportSnapshot({ ...source, source_state_sha256: "0".repeat(64) }),
    /checksum mismatch/,
  );
  await assert.rejects(
    exportSnapshot({ ...source, document_type: "office" }),
    /Unsupported legacy document type/,
  );
  for (const value of [
    null,
    {},
    { state: source.state },
    { ...source, state: null },
  ])
    await assert.rejects(
      exportSnapshot(value),
      /Invalid legacy document snapshot/,
    );
});

test("offline CLI writes Markdown and DOCX, validates format, and preserves output on checksum failure", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "document-migration-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const input = join(directory, "source.json");
  const run = (output: string) =>
    spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        fileURLToPath(new URL("./export-cli.ts", import.meta.url)),
        input,
        output,
      ],
      { encoding: "utf8" },
    );
  await writeFile(input, JSON.stringify(markdownSnapshot()));
  const markdownPath = join(directory, "document.md");
  let result = run(markdownPath);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await readFile(markdownPath, "utf8"), markdown);
  result = run(join(directory, "wrong.docx"));
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /must end in .md/);
  await writeFile(
    input,
    JSON.stringify({
      ...markdownSnapshot(),
      source_state_sha256: "0".repeat(64),
    }),
  );
  result = run(markdownPath);
  assert.notEqual(result.status, 0);
  assert.equal(await readFile(markdownPath, "utf8"), markdown);
  await writeFile(input, JSON.stringify(richSnapshot()));
  const docxPath = join(directory, "document.docx");
  result = run(docxPath);
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    strFromU8(unzipSync(await readFile(docxPath))["word/document.xml"]!),
    /富文本内容 😀/,
  );
});
