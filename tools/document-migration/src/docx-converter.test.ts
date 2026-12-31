import assert from "node:assert/strict";
import test from "node:test";
import { unzipSync, strFromU8 } from "fflate";
import * as Y from "yjs";
import {
  convertRichDocument,
  decodeRichState,
  inspectRichDocument,
  type RichNode,
} from "./docx-converter.js";

const text = (value: string): RichNode => ({ type: "text", text: value });
const paragraph = (value: string): RichNode => ({
  type: "paragraph",
  content: [text(value)],
});

test("DOCX preserves real text, list numbering, checks, links and merged tables", async () => {
  const root: RichNode = {
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { level: 2 },
        content: [
          {
            type: "text",
            text: "中文 😀",
            marks: [
              { type: "bold" },
              { type: "textStyle", attrs: { color: "#ff0000" } },
            ],
          },
        ],
      },
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "外链",
            marks: [{ type: "link", attrs: { href: "https://example.test/" } }],
          },
        ],
      },
      {
        type: "orderedList",
        attrs: { start: 3 },
        content: [
          { type: "listItem", content: [paragraph("步骤三")] },
          { type: "listItem", content: [paragraph("步骤四")] },
        ],
      },
      {
        type: "taskList",
        content: [
          {
            type: "taskItem",
            attrs: { checked: true },
            content: [paragraph("已完成")],
          },
          {
            type: "taskItem",
            attrs: { checked: false },
            content: [paragraph("待办")],
          },
        ],
      },
      {
        type: "codeBlock",
        attrs: { language: "go" },
        content: [text("  code\n\tnext")],
      },
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableHeader",
                attrs: { colspan: 2, rowspan: 1, colwidth: [100, 100] },
                content: [paragraph("合并表头")],
              },
            ],
          },
          {
            type: "tableRow",
            content: [
              { type: "tableCell", content: [paragraph("A")] },
              { type: "tableCell", content: [paragraph("B")] },
            ],
          },
        ],
      },
    ],
  };
  const { data, report } = await convertRichDocument(root);
  const files = unzipSync(data),
    xml = strFromU8(files["word/document.xml"]!);
  for (const value of [
    "中文 😀",
    "步骤三",
    "步骤四",
    "已完成",
    "待办",
    "合并表头",
  ])
    assert.ok(xml.includes(value), value);
  assert.match(xml, /w:val="Heading2"/);
  assert.match(xml, /w:color w:val="FF0000"/);
  assert.match(xml, /w14:checked w14:val="1"/);
  assert.match(xml, /w:gridSpan w:val="2"/);
  assert.match(strFromU8(files["word/numbering.xml"]!), /w:start w:val="3"/);
  assert.match(
    strFromU8(files["word/_rels/document.xml.rels"]!),
    /https:\/\/example.test\//,
  );
  assert.ok(report.text.includes("  code\n\tnext"));
  assert.match(xml, /<w:br\/>/);
  assert.match(xml, /<w:tab\/>/);
  assert.match(xml, /xml:space="preserve">  code/);
  assert.equal(report.nodes.table, 1);
});

test("image bytes are embedded and missing assets block conversion", async () => {
  const root: RichNode = {
    type: "doc",
    content: [
      {
        type: "documentImage",
        attrs: { fileId: "image", width: 50, alignment: "right", alt: "图片" },
      },
    ],
  };
  await assert.rejects(convertRichDocument(root), /Missing image asset/);
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8\/x8AAwMCAO+a9N8AAAAASUVORK5CYII=",
    "base64",
  );
  const result = await convertRichDocument(
    root,
    new Map([["file:image", { data: png, type: "png", width: 1, height: 1 }]]),
  );
  const files = unzipSync(result.data);
  const image = Object.entries(files).find(
    ([name]) => name.startsWith("word/media/") && name.endsWith(".png"),
  );
  assert.ok(image);
  assert.deepEqual(Buffer.from(image[1]), png);
  assert.match(strFromU8(files["word/document.xml"]!), /w:jc w:val="right"/);
});

test("raw Yjs content is inspected without dropping unknown nodes or attributes", () => {
  const ydoc = new Y.Doc(),
    body = ydoc.getXmlFragment("body"),
    node = new Y.XmlElement("unknownWidget");
  body.insert(0, [node]);
  const decoded = decodeRichState(Y.encodeStateAsUpdate(ydoc));
  assert.throws(() => inspectRichDocument(decoded), /Unsupported node/);
  assert.throws(
    () =>
      inspectRichDocument({
        type: "doc",
        content: [{ type: "paragraph", attrs: { customImportant: "data" } }],
      }),
    /Unsupported attribute/,
  );
  assert.throws(
    () =>
      inspectRichDocument({
        type: "doc",
        content: [
          { type: "text", text: "x", marks: [{ type: "unknownMark" }] },
        ],
      }),
    /Unsupported mark/,
  );
});
