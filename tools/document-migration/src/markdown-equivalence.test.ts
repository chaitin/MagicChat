import assert from "node:assert/strict";
import test from "node:test";
import { markdownStructure } from "./markdown-equivalence.js";
import { referenceProblems } from "./references.js";

test("online verification accepts syntax normalization but catches lost content and changed grants-bearing links", () => {
  assert.equal(
    markdownStructure("[链接](<https://example.com/a>)\n\n- 内容\n"),
    markdownStructure("[链接](https://example.com/a)\n\n* 内容\n\n"),
  );
  assert.notEqual(markdownStructure("**重要**"), markdownStructure("重要"));
  assert.notEqual(
    markdownStructure("[链接](https://example.com/a)"),
    markdownStructure("[链接](https://example.com/b)"),
  );
  assert.notEqual(
    markdownStructure("```js\nx()\n```"),
    markdownStructure("```js\ny()\n```"),
  );
});
test("external links and data images pass while unresolved private references block", () => {
  assert.deepEqual(referenceProblems("[链接](https://example.com/a)"), []);
  assert.deepEqual(
    referenceProblems("![图](data:image/png;base64,aGVsbG8=)"),
    [],
  );
  assert.ok(referenceProblems("[下载](file:secret)").length);
  assert.ok(referenceProblems("[文档](/documents/document/old-id)").length);
  assert.ok(
    referenceProblems('<iframe src="https://example.com"></iframe>').length,
  );
});

test("raw HTML private references are blocked, including entity-encoded attributes", () => {
  for (const body of [
    '<img src="/api/client/temporary-files/private/content">',
    "<IMG SRC='/api/client/documents/private'>",
    '<a href="/documents/markdown/old-id">旧文档</a>',
    "<a href=/documents/document/old-id>旧文档</a>",
    '<img src="https://chat.invalid/api/client/temporary-files/private/content">',
    '<img src="&#47;api/client/temporary-files/private/content">',
    '<template><img src="/api/client/temporary-files/private/content"></template>',
    '<img srcset="https://example.com/a.png 1x, /api/client/temporary-files/private/content 2x">',
  ])
    assert.ok(
      referenceProblems(body).includes(
        "internal_reference_resolution_required",
      ),
      body,
    );
  assert.ok(
    referenceProblems('<a href="java&#x73;cript:alert(1)">x</a>').includes(
      "unsafe_embedded_content",
    ),
  );
  assert.deepEqual(
    referenceProblems(
      '<img src="https://example.com/a.png"><a href="https://example.com">x</a>',
    ),
    ["html_resource_migration_required"],
  );
  assert.deepEqual(
    referenceProblems('<svg><template title="inert"></template></svg>'),
    [],
  );
  assert.deepEqual(
    referenceProblems(
      '`<img src="/api/client/temporary-files/private/content">`',
    ),
    [],
  );
  assert.deepEqual(
    referenceProblems(
      '```html\n<img src="/api/client/temporary-files/private/content">\n```',
    ),
    [],
  );
});

test("document links are rewritten structurally, leaving inline code and code blocks intact", async () => {
  const { documentReferences, rewriteDocumentReferences } =
    await import("./references.js");
  const id = "10000000-0000-4000-8000-000000000001";
  const route = `/documents/markdown/${id}`;
  const code = `\`${route}\`\n\n\`\`\`\n${route}\n\`\`\``;
  assert.deepEqual(documentReferences(code), []);
  assert.equal(rewriteDocumentReferences(code, {}), code);
  const body = `[文档](${route}?token=old)\n\n${code}`;
  assert.equal(
    rewriteDocumentReferences(body, {
      [id]: "https://docs.invalid/studio/docs/new",
    }),
    `[文档](https://docs.invalid/studio/docs/new)\n\n${code}`,
  );
});

test("internal autolinks replace the URL while preserving inert source text", async () => {
  const { documentReferences, rewriteDocumentReferences } =
    await import("./references.js");
  const id = "10000000-0000-4000-8000-000000000001";
  const old = `https://chat.test/documents/markdown/${id}?token=secret#old`;
  const target = "https://docs.invalid/studio/docs/new";
  const source = `<${old}>`;
  assert.deepEqual(documentReferences(source), [id]);
  const result = rewriteDocumentReferences(source, { [id]: target });
  assert.equal(result, `<${target}>`);
  const ast = JSON.parse(markdownStructure(result));
  assert.equal(
    ast[1].children[0].attrs.find(([key]: string[]) => key === "href")[1],
    target,
  );
  assert.equal(ast[1].children[1].content, target);
  const inert = `\`${source}\`\n\n\`\`\`\n${source}\n\`\`\``;
  assert.equal(rewriteDocumentReferences(inert, {}), inert);
  assert.equal(
    rewriteDocumentReferences("<https://example.com/>", {}),
    "<https://example.com/>",
  );
  assert.throws(
    () => rewriteDocumentReferences(source, {}),
    /Unresolved document reference/,
  );
  assert.throws(
    () => rewriteDocumentReferences(source, { [id]: "javascript:alert(1)" }),
    /Invalid target document URL/,
  );
});
