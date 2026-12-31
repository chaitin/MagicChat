import { open } from "node:fs/promises";

// Shared with server/internal/documentmigration/source_json.go. This budgets the
// entire UTF-8 JSON, including Base64 and source evidence, below V8's limit.
export const MAX_SOURCE_JSON_BYTES = 256 * 1024 * 1024;
const tooLarge = () =>
  new Error(
    "Source JSON exceeds 256 MiB encoded limit; reduce the migration scope (for example with --project)",
  );

export async function readSourceJSON(
  path: string,
  limit = MAX_SOURCE_JSON_BYTES,
): Promise<unknown> {
  const file = await open(path, "r");
  try {
    if ((await file.stat()).size > limit) throw tooLarge();
    const chunks: Buffer[] = [];
    let size = 0;
    // Also bound the stream, in case a file grows after stat. Decode only after
    // the complete byte count has passed, never readFile(..., 'utf8').
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      size += chunk.length;
      if (size > limit) throw tooLarge();
      chunks.push(Buffer.from(chunk));
    }
    return JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
  } finally {
    await file.close();
  }
}

// Count JSON strings in small chunks before constructing one large string.
// Controls and lone surrogates can expand to six bytes; UTF-8 length alone is
// insufficient. The final check includes optional pretty-print whitespace.
export function stringifySourceJSON(
  value: unknown,
  pretty = false,
  limit = MAX_SOURCE_JSON_BYTES,
): string {
  let size = 0;
  const add = (bytes: number) => {
    size += bytes;
    if (size > limit) throw tooLarge();
  };
  const string = (text: string) => {
    add(2);
    for (let start = 0; start < text.length;) {
      let end = Math.min(start + 65536, text.length);
      const last = text.charCodeAt(end - 1);
      if (end < text.length && last >= 0xd800 && last <= 0xdbff) end++;
      add(Buffer.byteLength(JSON.stringify(text.slice(start, end))) - 2);
      start = end;
    }
  };
  const active = new Set<object>();
  const visit = (item: unknown): void => {
    if (typeof item === "string") return string(item);
    if (item === null || typeof item !== "object") {
      add(Buffer.byteLength(JSON.stringify(item) ?? "null"));
      return;
    }
    if (active.has(item)) throw new Error("Circular source JSON");
    active.add(item);
    add(2);
    if (Array.isArray(item)) {
      item.forEach((child, index) => {
        if (index) add(1);
        visit(child);
      });
    } else {
      let count = 0;
      for (const [key, child] of Object.entries(item)) {
        if (child === undefined) continue;
        if (count++) add(1);
        string(key);
        add(1);
        visit(child);
      }
    }
    active.delete(item);
  };
  visit(value);
  // Pretty output can be larger than compact JSON. Reserve its whitespace by
  // counting indentation/newlines before serialization rather than afterwards.
  if (pretty) {
    const whitespace = (item: unknown, depth: number): void => {
      if (item === null || typeof item !== "object") return;
      const children = Array.isArray(item)
        ? item
        : Object.values(item).filter((v) => v !== undefined);
      if (children.length) {
        add(children.length * (1 + (depth + 1) * 2) + 1 + depth * 2);
        if (!Array.isArray(item)) add(children.length); // spaces after colons
        children.forEach((child) => whitespace(child, depth + 1));
      }
    };
    whitespace(value, 0);
  }
  return JSON.stringify(value, null, pretty ? 2 : undefined);
}
