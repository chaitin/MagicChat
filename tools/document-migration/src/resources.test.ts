import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import {
  resourceReferences,
  rewriteResources,
  resourceFileID,
  resourceBytes,
} from "./resources.js";
import { digest, type Source } from "./migration.js";
import { resourceIDs } from "./references.js";
import * as Y from "yjs";
import MarkdownIt from "markdown-it";

const href = `/studio/api/documents/${"a".repeat(32)}/images/${"b".repeat(32)}`;
test("image destination spans follow CommonMark tokens even with brackets inside code", () => {
  const id = randomUUID();
  for (const label of [
    "`a]b`",
    "``a]b`c``",
    "`a[b`",
    "[nested `a]b`]",
    "`a](fake)b`",
    "text `a]b`\n   ",
  ]) {
    for (const angled of [false, true]) {
      const url = `attachment:${id}`;
      const input = `![${label}](${angled ? `<${url}>` : url} "keep ]( title")`;
      const ref = resourceReferences(input)[0]!;
      assert.equal(ref.key, id);
      assert.equal(input.slice(ref.start, ref.end), url);
      const output = rewriteResources(input, { [id]: href });
      assert.equal(
        output,
        `![${label}](${angled ? `<${href}>` : href} "keep ]( title")`,
      );
      const image = new MarkdownIt()
        .parseInline(output, {})[0]!
        .children!.find((t) => t.type === "image")!;
      assert.equal(image.attrGet("src"), href);
      assert.equal(
        image.content,
        new MarkdownIt()
          .parseInline(input, {})[0]!
          .children!.find((t) => t.type === "image")!.content,
      );
    }
  }
});
test("explicit offline URLs identify attachments independently of filename extensions", () => {
  const urls = [
    "https://files.example/download?token=expiring",
    "https://files.example/report.bin",
  ];
  const attachment = href.replace("/images/", "/attachments/");
  const assets = Object.fromEntries(
    urls.map((url) => [
      url,
      {
        mime: "application/octet-stream",
        data: Buffer.from("bytes").toString("base64"),
        sha256: digest("bytes"),
      },
    ]),
  );
  const input = `[download](${urls[0]})\n\n[report.bin][ref]\n\n[ref]: ${urls[1]}\n\n<${urls[0]}>\n\n\`[inert](${urls[1]})\``;
  assert.equal(resourceReferences(input).length, 0);
  assert.equal(resourceReferences(input, assets).length, 3);
  const output = rewriteResources(
    input,
    Object.fromEntries(urls.map((url) => [url, attachment])),
  );
  const html = new MarkdownIt().render(output);
  assert.equal(html.split(`href="${attachment}"`).length - 1, 3);
  assert.ok(output.includes(`\`[inert](${urls[1]})\``));
  assert.equal(
    resourceReferences("[contact](mailto:person@example.bin)", {
      "mailto:person@example.bin": {},
    }).length,
    0,
  );
});
test("multiline resource labels allow trailing indentation after parsed children", async () => {
  const id = randomUUID();
  const attachment = href.replace("/images/", "/attachments/");
  for (const label of [
    "report.pdf\n   ",
    "**report**\n  ",
    "`a]b`\n ",
    "![Preview](https://files.example/image.png)\n  ",
    "nested [report]\r\n\t",
  ]) {
    for (const destination of [`attachment:${id}`, `<attachment:${id}>`]) {
      const input = `[${label}](${destination} \"download\")`;
      const output = rewriteResources(input, {
        [id]: attachment,
        ["https://files.example/image.png"]: href,
      });
      const tokens = new MarkdownIt().parseInline(output, {})[0]!.children!;
      assert.equal(
        tokens.find((t) => t.type === "link_open")!.attrGet("href"),
        attachment,
      );
      assert.ok(
        output.includes(label.replace("https://files.example/image.png", href)),
      );
      const owner = randomUUID(),
        project = randomUUID();
      const source: Source = {
        version: 1,
        instance: randomUUID(),
        evidence: {},
        projects: [
          {
            id: project,
            title: "project",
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
            title: "document",
            creator_sub: owner,
            document_type: "markdown",
            engine: "",
            blockers: [],
            markdown: input,
          },
        ],
      };
      assert.deepEqual(await resourceIDs(source), [id]);
    }
  }
});
test("attachment autolinks become clickable explicit links with relative upload hrefs", () => {
  const parser = new MarkdownIt();
  const attachment = href.replace("/images/", "/attachments/");
  for (const url of [
    "https://files.example/report.pdf",
    "https://files.example/a[b]_report.pdf?x=1&y=2",
    "https://files.example/" + "long/".repeat(100) + "report.pdf",
  ]) {
    const input = `<${url}> and [download](${url}) and \`<${url}>\``;
    const output = rewriteResources(input, { [url]: attachment });
    const tokens = parser.parseInline(output, {})[0]!.children!;
    assert.equal(tokens.filter((t) => t.type === "link_open").length, 2);
    assert.ok(
      tokens
        .filter((t) => t.type === "link_open")
        .every((t) => t.attrGet("href") === attachment),
    );
    assert.equal(tokens.find((t) => t.type === "text")!.content, url);
    assert.equal(
      tokens.find((t) => t.type === "code_inline")!.content,
      `<${url}>`,
    );
    assert.equal(
      tokens.filter((t) =>
        ["em_open", "strong_open", "html_inline"].includes(t.type),
      ).length,
      0,
    );
  }
});
test("rewrites only real Markdown resource destinations and keeps labels, titles, code and whitespace", () => {
  const id = randomUUID(),
    url = `attachment:${id}`;
  const input = `![图](<${url}> "title")\n\n[下载](${url})\n\n![ref][id]\n\n[id]: ${url} "ref title"\n\n\`![code](${url})\`\n\n\`\`\`\n![code](${url})\n\`\`\`\n`;
  assert.equal(resourceReferences(input).length, 3);
  assert.ok(resourceReferences(input).every((r) => r.key === id));
  const output = rewriteResources(input, { [id]: href });
  assert.ok(output.startsWith(`![图](<${href}> "title")`));
  assert.ok(output.includes(`[下载](${href})`));
  assert.ok(output.includes(`[id]: ${href} "ref title"`));
  assert.ok(output.includes(`\`![code](${url})\``));
  assert.ok(output.endsWith(`![code](${url})\n\`\`\`\n`));
});
test("recognizes managed IDs and signed object URLs without fetching network addresses", () => {
  const id = randomUUID();
  for (const url of [
    `file:${id}`,
    `attachment:${id}`,
    `/api/client/temporary-files/${id}/content`,
    `https://old.invalid/api/client/temporary-files/${id}?token=old`,
    `https://old.invalid/magicchat-temporary/temporary-files/standard/2026/12/20/${id}?signature=old`,
  ])
    assert.equal(resourceFileID(url), id, url);
  assert.equal(
    resourceReferences("[页面](https://example.com/page)").length,
    0,
  );
});
test("data images and packaged assets retain exact bytes; corrupt and missing resources block", () => {
  const data = Buffer.from("original animated image"),
    asset = {
      mime: "image/gif",
      data: data.toString("base64"),
      sha256: digest(data),
    };
  const ref = resourceReferences(
    `![动图](data:image/gif;base64,${asset.data})`,
  )[0]!;
  assert.deepEqual(resourceBytes(ref).bytes, data);
  const external = resourceReferences("![图](https://example.com/a.png)")[0]!;
  assert.throws(() => resourceBytes(external), /bytes required/);
  assert.throws(
    () =>
      resourceBytes(external, { [external.key]: { ...asset, sha256: "bad" } }),
    /checksum/,
  );
  assert.throws(
    () =>
      rewriteResources("![图](https://example.com/a.png)", {
        [external.key]: "https://admin.invalid/file",
      }),
    /href/,
  );
});

test("source resource discovery includes plain and Yjs Markdown without treating code as files", async () => {
  const first = randomUUID(),
    second = randomUUID(),
    inert = randomUUID(),
    owner = randomUUID(),
    project = randomUUID();
  const y = new Y.Doc();
  y.getText("markdown").insert(0, `[附件](attachment:${second})`);
  const state = Y.encodeStateAsUpdate(y);
  y.destroy();
  const doc = {
    id: randomUUID(),
    project_id: project,
    parent_id: null,
    kind: "document",
    title: "文档",
    creator_sub: owner,
    document_type: "markdown",
    engine: "",
    blockers: [],
  };
  const source: Source = {
    version: 1,
    instance: randomUUID(),
    evidence: {},
    projects: [
      {
        id: project,
        title: "项目",
        owner_sub: owner,
        personal: true,
        groups: [],
      },
    ],
    documents: [
      {
        ...doc,
        markdown: `![图](attachment:${first})\n\n\`![代码](attachment:${inert})\``,
      },
      {
        ...doc,
        id: randomUUID(),
        state: Buffer.from(state).toString("base64"),
        source_state_sha256: digest(state),
        engine: "yjs",
      },
    ],
  };
  assert.deepEqual(await resourceIDs(source), [first, second].sort());
});

test("resource rewriting preserves nested labels and titles containing link delimiters", () => {
  const id = randomUUID();
  const source = `![nested [label]](attachment:${id} "keep ]( title")`;
  assert.equal(
    rewriteResources(source, { [id]: href }),
    `![nested [label]](${href} "keep ]( title")`,
  );
  const url = "https://old.invalid/a.png?a=1&b=2";
  const input = "![escaped](https://old.invalid/a.png?a=1&amp;b=2)";
  assert.equal(resourceReferences(input)[0]!.key, url);
  assert.equal(rewriteResources(input, { [url]: href }), `![escaped](${href})`);
});

test("linked images rewrite independent destination spans for shorter and longer source URLs", () => {
  const attachment = href.replace("/images/", "/attachments/");
  for (const prefix of [
    "https://old.invalid/",
    `https://old.invalid/${"long/".repeat(80)}`,
  ]) {
    const thumbnail = prefix + "thumb.png";
    const full = prefix + "full.png";
    for (const angled of [false, true]) {
      const destination = (url: string) => (angled ? `<${url}>` : url);
      const input = `[![Preview](${destination(thumbnail)} "image ]( title")](${destination(full)} "full title")`;
      const refs = resourceReferences(input).sort((a, b) => a.start - b.start);
      assert.equal(refs.length, 2);
      assert.ok(refs[0]!.end <= refs[1]!.start);
      assert.equal(input.slice(refs[0]!.start, refs[0]!.end), thumbnail);
      assert.equal(input.slice(refs[1]!.start, refs[1]!.end), full);
      assert.equal(
        rewriteResources(input, { [thumbnail]: href, [full]: attachment }),
        `[![Preview](${destination(href)} "image ]( title")](${destination(attachment)} "full title")`,
      );
    }
  }
});

test("reference-style attachments keep the visible filename, including collapsed and shortcut references", () => {
  const id = randomUUID();
  const bytes = Buffer.from("report bytes");
  const assets = {
    [id]: {
      mime: "application/pdf",
      data: bytes.toString("base64"),
      sha256: digest(bytes),
    },
  };
  for (const [link, definition] of [
    ["[report.pdf][REPORT]", "report"],
    ["[report.pdf][]", "report.pdf"],
    ["[report.pdf]", "report.pdf"],
    ["[**report**.pdf][download]", "download"],
  ]) {
    // Definitions can precede usages; names must not depend on traversal order.
    const input = `[${definition}]: attachment:${id} "original title"\n\n${link}\n`;
    const ref = resourceReferences(input)[0]!;
    assert.equal(ref.name, "report.pdf");
    assert.equal(resourceBytes(ref, assets).name, "report.pdf");
    assert.equal(
      rewriteResources(input, { [id]: href }),
      `[${definition}]: ${href} "original title"\n\n${link}\n`,
    );
  }
});

test("file extensions do not turn mail and other non-web protocols into resource downloads", () => {
  const input = [
    "[联系](mailto:alice@example.md)",
    "[联系](MAILTO:alice@example.zip)",
    "<alice@example.pdf>",
    "[电话](tel:123.pdf)",
    "[定位](custom:report.zip)",
  ].join("\n\n");
  assert.deepEqual(resourceReferences(input), []);
  assert.equal(rewriteResources(input, {}), input);
  for (const url of [
    "https://files.example/report.pdf",
    "http://files.example/report.zip",
    "/files/report.pdf",
    "reports/report.pdf",
    "../report.zip",
  ])
    assert.equal(resourceReferences(`[报告](${url})`).length, 1);
});

test("rich images with only managed external URLs are collected for packaging", async () => {
  const owner = randomUUID(),
    project = randomUUID();
  const ids = [randomUUID(), randomUUID()];
  const y = new Y.Doc();
  for (const [i, url] of [
    `https://files.example/objects/temporary-files/standard/2026/12/20/${ids[0]}?signature=example`,
    `https://chat.example/api/client/temporary-files/${ids[1]}/content`,
    "https://files.example/public/image.png",
  ].entries()) {
    const image = new Y.XmlElement("documentImage");
    image.setAttribute("externalUrl", url);
    y.getXmlFragment("body").insert(i, [image]);
  }
  const state = Y.encodeStateAsUpdate(y);
  y.destroy();
  const source: Source = {
    version: 1,
    instance: randomUUID(),
    evidence: {},
    projects: [
      {
        id: project,
        title: "项目",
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
        title: "图片",
        creator_sub: owner,
        document_type: "document",
        engine: "yjs",
        state: Buffer.from(state).toString("base64"),
        source_state_sha256: digest(state),
        blockers: [],
      },
    ],
  };
  assert.deepEqual(await resourceIDs(source), ids.sort());
  source.documents[0]!.remote = { service: "remote", key: "remote" };
  assert.deepEqual(await resourceIDs(source), []);
});
