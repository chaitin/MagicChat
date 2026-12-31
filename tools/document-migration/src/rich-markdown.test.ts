import assert from "node:assert/strict";
import test from "node:test";
import { richMarkdown } from "./rich-markdown.js";
import MarkdownIt from "markdown-it";
import type { RichNode } from "./docx-converter.js";

const parser = new MarkdownIt({ html: true });

test("task-item continuation blocks remain paragraphs and nested lists, excluding checkbox width", () => {
  const paragraph = (text: string): RichNode => ({
    type: "paragraph",
    content: [{ type: "text", text }],
  });
  for (const checked of [false, true]) {
    const marker = checked ? "x" : " ";
    const cases: { block: RichNode; markdown: string }[] = [
      { block: paragraph("second"), markdown: "second" },
      {
        block: {
          type: "bulletList",
          content: [{ type: "listItem", content: [paragraph("nested")] }],
        },
        markdown: "- nested",
      },
      {
        block: {
          type: "orderedList",
          attrs: { start: 10 },
          content: [{ type: "listItem", content: [paragraph("numbered")] }],
        },
        markdown: "10. numbered",
      },
      {
        block: {
          type: "taskList",
          content: [
            {
              type: "taskItem",
              attrs: { checked: !checked },
              content: [
                paragraph("nested task"),
                paragraph("nested continuation"),
              ],
            },
          ],
        },
        markdown: `- [${checked ? " " : "x"}] nested task\n\n  nested continuation`,
      },
      {
        block: { type: "blockquote", content: [paragraph("quoted")] },
        markdown: "> quoted",
      },
    ];
    for (const { block, markdown } of cases) {
      const actual = richMarkdown({
        type: "doc",
        content: [
          {
            type: "taskList",
            content: [
              {
                type: "taskItem",
                attrs: { checked },
                content: [paragraph("first"), block, paragraph("last")],
              },
              {
                type: "taskItem",
                attrs: { checked },
                content: [paragraph("sibling")],
              },
            ],
          },
        ],
      });
      const expected = `- [${marker}] first\n\n  ${markdown.replaceAll("\n", "\n  ")}\n\n  last\n\n- [${marker}] sibling\n`;
      assert.equal(
        parser.render(actual),
        parser.render(expected),
        JSON.stringify({ checked, type: block.type }),
      );
      assert.ok(
        parser
          .parse(actual, {})
          .every(
            (token) => token.type !== "code_block" && token.type !== "fence",
          ),
      );
    }
  }
});

test("ordinary list continuation retains the width of its actual bullet or ordered marker", () => {
  const paragraph = (text: string): RichNode => ({
    type: "paragraph",
    content: [{ type: "text", text }],
  });
  for (const [type, prefix] of [
    ["bulletList", "- "],
    ["orderedList", "10. "],
  ] as const) {
    const root: RichNode = {
      type: "doc",
      content: [
        {
          type,
          ...(type === "orderedList" ? { attrs: { start: 10 } } : {}),
          content: [
            {
              type: "listItem",
              content: [paragraph("first"), paragraph("second")],
            },
          ],
        },
      ],
    };
    const result = richMarkdown(root);
    const expected =
      type === "orderedList"
        ? "10. first\n\n    second\n"
        : "- first\n\n  second\n";
    assert.equal(parser.render(result), parser.render(expected), prefix);
  }
});

test("strike combined with emphasis preserves parsed text and all marks at inline boundaries", () => {
  for (const [types, open, close] of [
    [["bold", "strike"], "<s><strong>", "</strong></s>"],
    [["italic", "strike"], "<s><em>", "</em></s>"],
    [["bold", "italic", "strike"], "<s><em><strong>", "</strong></em></s>"],
  ] as const) {
    for (const text of ["important", "中。", "。中", " important "]) {
      for (const [before, after] of [
        ["before", "after"],
        ["", "after"],
        ["before", ""],
        ["before ", " after"],
      ]) {
        for (const marks of [types, [...types].reverse()]) {
          const result = richMarkdown({
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [
                  { type: "text", text: before! },
                  {
                    type: "text",
                    text,
                    marks: marks.map((type) => ({ type })),
                  },
                  { type: "text", text: after! },
                ],
              },
            ],
          });
          const expected = text.replace(
            /^(\s*)(.*?)(\s*)$/,
            (_m, leading, core, trailing) =>
              `${leading}${open}${core}${close}${trailing}`,
          );
          assert.equal(
            parser.render(result),
            `<p>${(before + expected + after).trimEnd()}</p>\n`,
            `${types.join("+")}: ${JSON.stringify([before, text, after])}`,
          );
        }
      }
    }
  }
});

test("table cells reject block code at any depth without affecting normal code blocks or inline code", () => {
  const code: RichNode = {
    type: "codeBlock",
    attrs: { language: "js" },
    content: [{ type: "text", text: "a\nb" }],
  };
  for (const type of ["tableHeader", "tableCell"]) {
    for (const content of [
      [code],
      [{ type: "blockquote", content: [code] }],
      [
        {
          type: "bulletList",
          content: [{ type: "listItem", content: [code] }],
        },
      ],
    ]) {
      assert.throws(
        () =>
          richMarkdown({
            type: "doc",
            content: [
              {
                type: "table",
                content: [{ type: "tableRow", content: [{ type, content }] }],
              },
            ],
          }),
        (error: unknown) =>
          error instanceof Error &&
          error.message === "table_code_block_not_supported",
      );
    }
  }
  assert.equal(
    parser.render(richMarkdown({ type: "doc", content: [code] })),
    '<pre><code class="language-js">a\nb\n</code></pre>\n',
  );
  const inline = richMarkdown({
    type: "doc",
    content: [
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                content: [
                  {
                    type: "paragraph",
                    content: [
                      { type: "text", text: "a()", marks: [{ type: "code" }] },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  });
  assert.match(parser.render(inline), /<code>a\(\)<\/code>/);
});

test("table cells allow only representable paragraph content instead of flattening blocks", () => {
  const paragraph: RichNode = {
    type: "paragraph",
    content: [{ type: "text", text: "quoted" }],
  };
  const blocks: RichNode[][] = [
    [{ type: "heading", attrs: { level: 2 }, content: paragraph.content }],
    [{ type: "blockquote", content: [paragraph] }],
    [
      {
        type: "bulletList",
        content: [{ type: "listItem", content: [paragraph] }],
      },
    ],
    [
      {
        type: "orderedList",
        content: [{ type: "listItem", content: [paragraph] }],
      },
    ],
    [
      {
        type: "taskList",
        content: [
          { type: "taskItem", attrs: { checked: true }, content: [paragraph] },
        ],
      },
    ],
    [{ type: "horizontalRule" }],
    [
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [{ type: "tableCell", content: [paragraph] }],
          },
        ],
      },
    ],
    [paragraph, paragraph],
    [
      {
        type: "paragraph",
        content: [{ type: "blockquote", content: [paragraph] }],
      },
    ],
  ];
  for (const type of ["tableCell", "tableHeader"]) {
    for (const content of blocks) {
      assert.throws(
        () =>
          richMarkdown({
            type: "doc",
            content: [
              {
                type: "table",
                content: [{ type: "tableRow", content: [{ type, content }] }],
              },
            ],
          }),
        { message: "table_block_structure_not_supported" },
        JSON.stringify(content),
      );
    }
  }
  const result = richMarkdown({
    type: "doc",
    content: [
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                content: [
                  {
                    type: "paragraph",
                    content: [
                      { type: "text", text: "one", marks: [{ type: "bold" }] },
                      { type: "hardBreak" },
                      { type: "text", text: "two", marks: [{ type: "code" }] },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  });
  const rendered = parser.render(result);
  assert.match(rendered, /<strong>one<\/strong>/);
  assert.match(rendered, /<br>/);
  assert.match(rendered, /<code>two<\/code>/);
});

test("emphasis beside punctuation retains text and marks without adding separators", () => {
  for (const [type, tag] of [
    ["bold", "strong"],
    ["italic", "em"],
    ["strike", "s"],
  ]) {
    for (const text of [
      "中。",
      "。中",
      "。中。",
      "(word)",
      "word!",
      "!word",
      "😀",
    ]) {
      const result = richMarkdown({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "before" },
              { type: "text", text, marks: [{ type: type! }] },
              { type: "text", text: "after" },
            ],
          },
        ],
      });
      assert.equal(
        parser.render(result),
        `<p>before<${tag}>${text}</${tag}>after</p>\n`,
        `${type}: ${text}`,
      );
    }
  }
});

test("literal paragraph indentation stays paragraph text, including split nodes and lines", () => {
  for (const text of [
    "    literal indent",
    "\tliteral indent",
    " \t literal indent",
  ]) {
    for (const content of [
      [{ type: "text", text }],
      [
        { type: "text", text: text.slice(0, 1) },
        { type: "text", text: text.slice(1) },
      ],
    ]) {
      const result = richMarkdown({
        type: "doc",
        content: [{ type: "paragraph", content }],
      });
      const tokens = parser.parse(result, {});
      assert.equal(tokens[0]!.type, "paragraph_open");
      assert.equal(tokens[1]!.children?.map((t) => t.content).join(""), text);
    }
  }
  const result = richMarkdown({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "line" },
          { type: "hardBreak" },
          { type: "text", text: "    literal indent" },
        ],
      },
    ],
  });
  assert.equal(parser.render(result), "<p>line<br>\n    literal indent</p>\n");
});

test("adjacent text with equivalent exported marks forms one formatted run", () => {
  const cases: { content: RichNode[]; expected: string }[] = [
    {
      content: [
        { type: "text", text: "a", marks: [{ type: "bold" }] },
        {
          type: "text",
          text: "b",
          marks: [
            { type: "bold" },
            { type: "textStyle", attrs: { color: "#ff0000" } },
          ],
        },
      ],
      expected: "<p><strong>ab</strong></p>\n",
    },
    {
      content: [
        { type: "text", text: "a", marks: [{ type: "italic" }] },
        {
          type: "text",
          text: "b",
          marks: [
            { type: "highlight", attrs: { color: "#ffff00" } },
            { type: "italic" },
          ],
        },
      ],
      expected: "<p><em>ab</em></p>\n",
    },
    {
      content: [
        {
          type: "text",
          text: "a ",
          marks: [{ type: "bold" }, { type: "italic" }],
        },
        {
          type: "text",
          text: " b",
          marks: [
            { type: "italic" },
            { type: "bold" },
            { type: "textStyle", attrs: { color: "#ff0000" } },
          ],
        },
      ],
      expected: "<p><em><strong>a  b</strong></em></p>\n",
    },
    {
      content: [
        { type: "text", text: "a", marks: [{ type: "bold" }] },
        {
          type: "text",
          text: "b",
          marks: [
            { type: "bold" },
            { type: "textStyle", attrs: { color: "#ff0000" } },
          ],
        },
        {
          type: "text",
          text: "c",
          marks: [
            { type: "bold" },
            { type: "highlight", attrs: { color: "#ffff00" } },
          ],
        },
        { type: "text", text: " plain" },
      ],
      expected: "<p><strong>abc</strong> plain</p>\n",
    },
  ];
  for (const { content, expected } of cases) {
    const root: RichNode = {
      type: "doc",
      content: [{ type: "paragraph", content }],
    };
    const before = JSON.stringify(root);
    assert.equal(parser.render(richMarkdown(root)), expected);
    assert.equal(
      JSON.stringify(root),
      before,
      "conversion must not mutate source marks or text",
    );
  }
});

test("literal rich text round-trips without creating Markdown structure or entities", () => {
  for (const value of [
    "# 标题",
    "1. 正文",
    "1) 正文",
    "+ 正文",
    "- 正文",
    "---",
    "正文 &copy; &#169; &amp;",
    "[链接](https://example.com)",
    "<img src=x>",
    "a | b",
    "a\\b *literal* _text_",
  ]) {
    const markdown = richMarkdown({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: value }] },
      ],
    });
    const tokens = parser.parse(markdown, {});
    assert.deepEqual(
      tokens.map((t) => t.type),
      ["paragraph_open", "inline", "paragraph_close"],
      value,
    );
    assert.deepEqual(
      tokens[1]!.children?.map((t) => [t.type, t.content]),
      [["text", value]],
      value,
    );
  }
  // Syntax can be split across rich text nodes; escaping must remain safe after concatenation.
  const markdown = richMarkdown({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: ["1", ".", " item &", "copy;"].map((text) => ({
          type: "text",
          text,
        })),
      },
    ],
  });
  assert.equal(parser.render(markdown), "<p>1. item &amp;copy;</p>\n");
});

test("emphasis keeps boundary whitespace outside delimiters and retains following text", () => {
  for (const [type, tag] of [
    ["bold", "strong"],
    ["italic", "em"],
    ["strike", "s"],
  ]) {
    for (const value of [
      "important ",
      " important",
      " important ",
      "\timportant\t",
    ]) {
      const markdown = richMarkdown({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "before" },
              { type: "text", text: value, marks: [{ type: type! }] },
              { type: "text", text: "normal" },
            ],
          },
        ],
      });
      const expected = value.replace("important", `<${tag}>important</${tag}>`);
      assert.equal(
        parser.render(markdown),
        `<p>before${expected}normal</p>\n`,
        `${type}: ${JSON.stringify(value)}`,
      );
    }
  }
  const whitespace = richMarkdown({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "before" },
          {
            type: "text",
            text: " ",
            marks: [{ type: "bold" }, { type: "italic" }],
          },
          { type: "text", text: "after" },
        ],
      },
    ],
  });
  assert.equal(parser.render(whitespace), "<p>before after</p>\n");
});

test("rich content becomes Markdown preserving headings, marks, lists, code and tables", () => {
  const text = (value: string) => ({ type: "text", text: value });
  const result = richMarkdown({
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 2 }, content: [text("标题")] },
      {
        type: "paragraph",
        content: [{ ...text("加粗"), marks: [{ type: "bold" }] }],
      },
      {
        type: "orderedList",
        attrs: { start: 3 },
        content: [
          {
            type: "listItem",
            content: [{ type: "paragraph", content: [text("事项")] }],
          },
        ],
      },
      {
        type: "codeBlock",
        attrs: { language: "js" },
        content: [text("const x = `value`;")],
      },
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableHeader",
                content: [{ type: "paragraph", content: [text("列")] }],
              },
            ],
          },
        ],
      },
    ],
  });
  assert.match(result, /## 标题/);
  assert.match(result, /\*\*加粗\*\*/);
  assert.match(result, /3\. 事项/);
  assert.match(result, /```js/);
  assert.match(result, /\| 列 \|/);
});
test("private images and unknown nodes cannot silently disappear", () => {
  assert.throws(
    () =>
      richMarkdown({
        type: "doc",
        content: [{ type: "documentImage", attrs: { fileId: "private" } }],
      }),
    /Private image/,
  );
  assert.throws(() =>
    richMarkdown({ type: "doc", content: [{ type: "unknown" }] }),
  );
});

test("merged table content survives as an expanded Markdown grid", () => {
  const p = (text: string) => ({
    type: "paragraph",
    content: [{ type: "text", text }],
  });
  const result = richMarkdown({
    type: "doc",
    content: [
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableHeader",
                attrs: { colspan: 2, rowspan: 1 },
                content: [p("合并标题")],
              },
            ],
          },
          {
            type: "tableRow",
            content: [
              { type: "tableCell", content: [p("左")] },
              { type: "tableCell", content: [p("右")] },
            ],
          },
        ],
      },
    ],
  });
  assert.match(result, /\| 合并标题 \|  \|/);
  assert.match(result, /\| 左 \| 右 \|/);
  assert.equal(result.match(/合并标题/g)?.length, 1);
});

test("private images are embedded with checked bytes instead of expiring URLs", async () => {
  const { createHash } = await import("node:crypto");
  const bytes = Buffer.from("image fixture");
  const result = richMarkdown(
    {
      type: "doc",
      content: [
        { type: "documentImage", attrs: { fileId: "image-id", alt: "图" } },
      ],
    },
    {
      "image-id": {
        mime: "image/png",
        data: bytes.toString("base64"),
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
    },
  );
  assert.match(result, /data:image\/png;base64,/);
  assert.ok(!result.includes("image-id"));
  assert.throws(
    () =>
      richMarkdown(
        {
          type: "doc",
          content: [{ type: "documentImage", attrs: { fileId: "x" } }],
        },
        { x: { mime: "image/png", data: "AAAA", sha256: "wrong" } },
      ),
    /checksum/,
  );
});
