import * as Y from "yjs";
import { yXmlFragmentToProsemirrorJSON } from "y-prosemirror";
import {
  AlignmentType,
  BorderStyle,
  CheckBox,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Packer,
  Paragraph,
  ShadingType,
  Tab,
  Table,
  TableCell,
  TableRow,
  TextRun,
  UnderlineType,
  WidthType,
  type IRunOptions,
  type ParagraphChild,
} from "docx";

export const converterVersion = "magicchat-docx-v1";
export type RichNode = {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  content?: RichNode[];
};
export type ImageAsset = {
  data: Uint8Array;
  type: "png" | "jpg" | "gif" | "bmp";
  width: number;
  height: number;
};
export type ConversionReport = {
  converter_version: string;
  text: string;
  nodes: Record<string, number>;
  images: string[];
  warnings: string[];
};

const allowed: Record<string, string[]> = {
  doc: [],
  paragraph: ["textAlign", "blockBackgroundColor"],
  heading: ["level", "textAlign", "blockBackgroundColor"],
  text: [],
  hardBreak: [],
  bulletList: ["blockBackgroundColor"],
  orderedList: ["start", "type", "blockBackgroundColor"],
  listItem: [],
  taskList: ["blockBackgroundColor"],
  taskItem: ["checked"],
  blockquote: ["blockBackgroundColor"],
  codeBlock: ["language", "blockBackgroundColor"],
  horizontalRule: ["lineStyle", "thickness"],
  table: ["blockBackgroundColor"],
  tableRow: [],
  tableCell: ["colspan", "rowspan", "colwidth", "align", "backgroundColor"],
  tableHeader: ["colspan", "rowspan", "colwidth", "align", "backgroundColor"],
  documentImage: ["alignment", "alt", "externalUrl", "fileId", "width"],
};
const marks: Record<string, string[]> = {
  bold: [],
  italic: [],
  strike: [],
  underline: [],
  code: [],
  link: ["href", "target", "rel", "class"],
  textStyle: ["color"],
  highlight: ["color"],
};
export function decodeRichState(state: Uint8Array): RichNode {
  const ydoc = new Y.Doc();
  try {
    Y.applyUpdate(ydoc, state);
    return yXmlFragmentToProsemirrorJSON(
      ydoc.getXmlFragment("body"),
    ) as RichNode;
  } finally {
    ydoc.destroy();
  }
}
export function imageKey(node: RichNode) {
  return typeof node.attrs?.fileId === "string" && node.attrs.fileId
    ? `file:${node.attrs.fileId}`
    : `url:${String(node.attrs?.externalUrl ?? "")}`;
}
export function inspectRichDocument(root: RichNode): ConversionReport {
  const report: ConversionReport = {
    converter_version: converterVersion,
    text: "",
    nodes: {},
    images: [],
    warnings: [],
  };
  function visit(node: RichNode) {
    if (!allowed[node.type]) throw new Error(`Unsupported node: ${node.type}`);
    for (const [key, value] of Object.entries(node.attrs ?? {}))
      if (!allowed[node.type]!.includes(key) && value !== null)
        throw new Error(`Unsupported attribute: ${node.type}.${key}`);
    for (const mark of node.marks ?? []) {
      if (!marks[mark.type]) throw new Error(`Unsupported mark: ${mark.type}`);
      for (const [key, value] of Object.entries(mark.attrs ?? {}))
        if (!marks[mark.type]!.includes(key) && value !== null)
          throw new Error(`Unsupported mark attribute: ${mark.type}.${key}`);
    }
    report.nodes[node.type] = (report.nodes[node.type] ?? 0) + 1;
    if (node.type === "text") report.text += node.text ?? "";
    if (node.type === "hardBreak") report.text += "\n";
    if (node.type === "documentImage") {
      const key = imageKey(node);
      if (key === "url:") throw new Error("Image has no source");
      report.images.push(key);
    }
    if (node.type === "codeBlock" && node.attrs?.language)
      report.warnings.push(
        `Code language retained in migration source: ${String(node.attrs.language)}`,
      );
    for (const child of node.content ?? []) visit(child);
    if (["paragraph", "heading", "codeBlock"].includes(node.type))
      report.text += "\n";
  }
  visit(root);
  return report;
}
function color(value: unknown): string | undefined {
  if (value == null || value === "") return undefined;
  const raw = String(value);
  if (/^#[a-f\d]{6}$/i.test(raw)) return raw.slice(1).toUpperCase();
  if (/^#[a-f\d]{3}$/i.test(raw))
    return raw
      .slice(1)
      .split("")
      .map((c) => c + c)
      .join("")
      .toUpperCase();
  const match = raw.match(/^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/);
  if (match)
    return match
      .slice(1)
      .map((c) => Number(c).toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase();
  throw new Error(`Unsupported color: ${raw}`);
}
function alignment(value: unknown) {
  if (value === "justify") return AlignmentType.JUSTIFIED;
  return value === "right"
    ? AlignmentType.RIGHT
    : value === "center"
      ? AlignmentType.CENTER
      : AlignmentType.LEFT;
}
function shading(value: unknown) {
  const fill = color(value);
  return fill ? { type: ShadingType.CLEAR, fill, color: "auto" } : undefined;
}

export async function convertRichDocument(
  root: RichNode,
  assets: ReadonlyMap<string, ImageAsset> = new Map(),
): Promise<{ data: Buffer; report: ConversionReport }> {
  const report = inspectRichDocument(root);
  const listFormats = {
    "1": LevelFormat.DECIMAL,
    a: LevelFormat.LOWER_LETTER,
    A: LevelFormat.UPPER_LETTER,
    i: LevelFormat.LOWER_ROMAN,
    I: LevelFormat.UPPER_ROMAN,
  };
  const numbering: {
    reference: string;
    levels: {
      level: number;
      format: (typeof listFormats)[keyof typeof listFormats];
      text: string;
      alignment: typeof AlignmentType.START;
      start: number;
    }[];
  }[] = [];
  let listSequence = 0;
  function inline(node: RichNode): ParagraphChild[] {
    if (node.type === "hardBreak") return [new TextRun({ break: 1 })];
    if (node.type !== "text")
      throw new Error(`Unsupported inline node ${node.type}`);
    let style: IRunOptions = {};
    let href: string | undefined;
    for (const mark of node.marks ?? []) {
      if (mark.type === "bold") style = { ...style, bold: true };
      if (mark.type === "italic") style = { ...style, italics: true };
      if (mark.type === "strike") style = { ...style, strike: true };
      if (mark.type === "underline")
        style = { ...style, underline: { type: UnderlineType.SINGLE } };
      if (mark.type === "code")
        style = { ...style, font: "Courier New", shading: { fill: "F2F2F2" } };
      if (mark.type === "textStyle") {
        const value = color(mark.attrs?.color);
        if (value) style = { ...style, color: value };
      }
      if (mark.type === "highlight") {
        const value = shading(mark.attrs?.color ?? "#ffff00");
        if (value) style = { ...style, shading: value };
      }
      if (mark.type === "link") {
        href = String(mark.attrs?.href ?? "");
        if (!/^(https?:|mailto:|tel:|#)/i.test(href))
          throw new Error(`Unsupported hyperlink: ${href}`);
      }
    }
    const runs = (node.text ?? "")
      .split(/(\n|\t)/)
      .filter(Boolean)
      .map((part) =>
        part === "\n"
          ? new TextRun({ ...style, break: 1 })
          : part === "\t"
            ? new TextRun({ ...style, children: [new Tab()] })
            : new TextRun({ ...style, text: part }),
      );
    return href
      ? [new ExternalHyperlink({ link: href, children: runs })]
      : runs;
  }
  type Context = {
    level?: number;
    ordered?: string;
    bullet?: boolean;
    checked?: boolean;
    quote?: number;
    background?: unknown;
    alignment?: unknown;
  };
  function blocks(
    nodes: RichNode[],
    context: Context = {},
  ): (Paragraph | Table)[] {
    const output: (Paragraph | Table)[] = [];
    for (const node of nodes) {
      const attrs = node.attrs ?? {};
      const background = attrs.blockBackgroundColor ?? context.background;
      if (
        node.type === "paragraph" ||
        node.type === "heading" ||
        node.type === "codeBlock"
      ) {
        const heading =
          node.type === "heading"
            ? [
                HeadingLevel.HEADING_1,
                HeadingLevel.HEADING_2,
                HeadingLevel.HEADING_3,
              ][Number(attrs.level) - 1]
            : undefined;
        if (node.type === "heading" && !heading)
          throw new Error("Unsupported heading level");
        let children = (node.content ?? []).flatMap(inline);
        if (context.checked !== undefined)
          children = [
            new CheckBox({ checked: context.checked }),
            new TextRun(" "),
            ...children,
          ];
        const fill = shading(background);
        output.push(
          new Paragraph({
            children,
            ...(heading ? { heading } : {}),
            alignment: alignment(attrs.textAlign ?? context.alignment),
            ...(fill ? { shading: fill } : {}),
            ...(context.quote
              ? {
                  indent: { left: context.quote * 360 },
                  border: {
                    left: {
                      style: BorderStyle.SINGLE,
                      size: 12,
                      color: "B0B0B0",
                      space: 8,
                    },
                  },
                }
              : {}),
            ...(node.type === "codeBlock"
              ? {
                  run: { font: "Courier New" },
                  spacing: { line: 240 },
                  shading: { fill: color(background) ?? "F2F2F2" },
                }
              : {}),
            ...(context.ordered
              ? {
                  numbering: {
                    reference: context.ordered,
                    level: context.level ?? 0,
                  },
                }
              : context.bullet
                ? { bullet: { level: context.level ?? 0 } }
                : {}),
          }),
        );
        // A task checkbox or list marker belongs to its first paragraph only.
        context = { ...context };
        delete context.checked;
        delete context.ordered;
        delete context.bullet;
      } else if (
        ["bulletList", "orderedList", "taskList"].includes(node.type)
      ) {
        const depth = context.level ?? 0;
        if (depth > 8) throw new Error("List depth exceeds DOCX limit");
        let reference: string | undefined;
        if (node.type === "orderedList") {
          const format =
            listFormats[String(attrs.type ?? "1") as keyof typeof listFormats];
          if (!format) throw new Error("Unsupported ordered list type");
          reference = `list-${++listSequence}`;
          numbering.push({
            reference,
            levels: Array.from({ length: 9 }, (_, level) => ({
              level,
              format,
              text: `%${level + 1}.`,
              alignment: AlignmentType.START,
              start: level === depth ? Number(attrs.start ?? 1) : 1,
            })),
          });
        }
        for (const item of node.content ?? []) {
          const itemContext: Context = { ...context, level: depth, background };
          if (reference) itemContext.ordered = reference;
          if (node.type === "bulletList") itemContext.bullet = true;
          if (node.type === "taskList")
            itemContext.checked = item.attrs?.checked === true;
          for (let index = 0; index < (item.content?.length ?? 0); index++) {
            const child = item.content![index]!;
            const nested = ["orderedList", "bulletList", "taskList"].includes(
              child.type,
            );
            output.push(
              ...blocks(
                [child],
                nested
                  ? { ...context, level: depth + 1, background }
                  : index === 0
                    ? itemContext
                    : { ...context, background },
              ),
            );
          }
        }
      } else if (node.type === "blockquote")
        output.push(
          ...blocks(node.content ?? [], {
            ...context,
            quote: (context.quote ?? 0) + 1,
            background,
          }),
        );
      else if (node.type === "horizontalRule") {
        const styles: Record<string, typeof BorderStyle.SINGLE> = {
          solid: BorderStyle.SINGLE,
        };
        const line = String(attrs.lineStyle ?? "solid");
        const style =
          line === "dashed"
            ? BorderStyle.DASHED
            : line === "dotted"
              ? BorderStyle.DOTTED
              : styles[line];
        if (!style) throw new Error("Unsupported rule style");
        output.push(
          new Paragraph({
            border: {
              bottom: {
                style,
                size: Number(attrs.thickness ?? 1) * 8,
                color: "808080",
              },
            },
          }),
        );
      } else if (node.type === "documentImage") {
        const asset = assets.get(imageKey(node));
        if (!asset) throw new Error(`Missing image asset: ${imageKey(node)}`);
        const width =
          (600 * Math.min(100, Math.max(20, Number(attrs.width ?? 100)))) / 100;
        output.push(
          new Paragraph({
            alignment: alignment(attrs.alignment),
            children: [
              new ImageRun({
                type: asset.type,
                data: asset.data,
                transformation: {
                  width,
                  height: (width * asset.height) / asset.width,
                },
                altText: {
                  title: String(attrs.alt ?? ""),
                  description: String(attrs.alt ?? ""),
                  name: String(attrs.alt ?? "image"),
                },
              }),
            ],
          }),
        );
      } else if (node.type === "table") {
        const rows = (node.content ?? []).map(
          (row) =>
            new TableRow({
              children: (row.content ?? []).map((cell) => {
                const a = cell.attrs ?? {};
                const widths = Array.isArray(a.colwidth)
                  ? a.colwidth.filter((v): v is number => typeof v === "number")
                  : [];
                const children = blocks(cell.content ?? [], {
                  alignment: a.align,
                  background:
                    background ??
                    (cell.type === "tableHeader" ? "#f0f0f0" : undefined),
                });
                if (
                  children.length === 0 ||
                  !(children.at(-1) instanceof Paragraph)
                )
                  children.push(new Paragraph(""));
                const fill = shading(
                  a.backgroundColor ??
                    background ??
                    (cell.type === "tableHeader" ? "#f0f0f0" : undefined),
                );
                return new TableCell({
                  children,
                  columnSpan: Number(a.colspan ?? 1),
                  rowSpan: Number(a.rowspan ?? 1),
                  ...(widths.length
                    ? {
                        width: {
                          size: widths.reduce((sum, n) => sum + n, 0) * 15,
                          type: WidthType.DXA,
                        },
                      }
                    : {}),
                  ...(fill ? { shading: fill } : {}),
                });
              }),
            }),
        );
        output.push(
          new Table({ rows, width: { size: 100, type: WidthType.PERCENTAGE } }),
        );
      } else throw new Error(`Unexpected block ${node.type}`);
    }
    return output;
  }
  const children = blocks(root.content ?? []);
  if (children.length === 0) children.push(new Paragraph(""));
  const document = new Document({
    styles: {
      default: { document: { run: { font: "Noto Sans SC", size: 22 } } },
    },
    numbering: { config: numbering },
    sections: [{ children }],
  });
  return { data: await Packer.toBuffer(document), report };
}
