import assert from "node:assert/strict";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  readSourceJSON,
  stringifySourceJSON,
  MAX_SOURCE_JSON_BYTES,
} from "./source-json.js";

test("source JSON byte budget includes encoding, aggregate assets, metadata and pretty whitespace", () => {
  for (const value of [
    {
      assets: { a: { data: "a".repeat(300) }, b: { data: "b".repeat(300) } },
      documents: ["snapshot"],
    },
    { evidence: "\u0000".repeat(40), document: "😀汉字".repeat(20) },
    {
      text: "a".repeat(65535) + "😀" + "\ud800",
      nested: [[{}, { value: null, omit: undefined }]],
    },
    [],
    {},
    { empty: [] },
  ])
    for (const pretty of [false, true]) {
      const expected = JSON.stringify(value, null, pretty ? 2 : undefined);
      const bytes = Buffer.byteLength(expected);
      assert.equal(stringifySourceJSON(value, pretty, bytes), expected);
      assert.throws(
        () => stringifySourceJSON(value, pretty, bytes - 1),
        /encoded limit/,
      );
    }
  assert.throws(
    () =>
      stringifySourceJSON(
        { assets: ["x".repeat(40), "y".repeat(40)], evidence: "metadata" },
        false,
        90,
      ),
    /encoded limit/,
  );
});

test("source JSON reader rejects a sparse 400 MiB package before UTF-8 decoding", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "migration-source-limit-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "source.json"),
    file = await open(path, "wx");
  await file.truncate(400 * 1024 * 1024);
  await file.close();
  await assert.rejects(
    readSourceJSON(path),
    /Source JSON exceeds 256 MiB encoded limit/,
  );
  // A small fixture checks the exact inclusive boundary without huge allocations.
  const text = JSON.stringify({
    documents: ["😀"],
    assets: { a: { data: "Ynl0ZXM=" } },
  });
  await writeFile(path, text);
  assert.deepEqual(
    await readSourceJSON(path, Buffer.byteLength(text)),
    JSON.parse(text),
  );
  await assert.rejects(
    readSourceJSON(path, Buffer.byteLength(text) - 1),
    /encoded limit/,
  );
  assert.equal(MAX_SOURCE_JSON_BYTES, 256 * 1024 * 1024);
});
