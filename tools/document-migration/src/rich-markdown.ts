import {
  decodeRichState,
  inspectRichDocument,
  type RichNode,
} from "./docx-converter.js";
import { createHash } from "node:crypto";

// Text nodes can start blocks or combine across mark boundaries. Escape every
// CommonMark ASCII punctuation character, including entity and list markers.
// A pipe entity also stays literal inside GFM table cells.
const escape = (text: string) =>
  text.replace(/[!-/:-@\[-`{-~]/g, (char) =>
    char === "|" ? "&#124;" : "\\" + char,
  );
const delimit = (value: string, marker: string) =>
  value.replace(
    /^(\s*)([\s\S]*?)(\s*)$/,
    (_match, leading, content, trailing) =>
      content ? `${leading}${marker}${content}${marker}${trailing}` : value,
  );
const html = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

// Markdown intentionally drops presentation-only colour, alignment and sizing.
// Unknown nodes and unresolved private images remain explicit errors.
export type EmbeddedAsset = { mime: string; data: string; sha256: string };

export class RichMarkdownError extends Error {
  constructor(
    readonly code:
      "table_code_block_not_supported" | "table_block_structure_not_supported",
  ) {
    super(code);
  }
}

// Canonicalize only the marks that survive Markdown conversion. Cosmetic
// marks and link presentation attributes must not split an otherwise identical
// run, and the original source nodes remain untouched for the migration backup.
function exportedMarks(node: RichNode): NonNullable<RichNode["marks"]> {
  return ["code", "bold", "italic", "strike", "underline", "link"].flatMap(
    (type) => {
      const mark = node.marks?.find((mark) => mark.type === type);
      if (!mark) return [];
      return type === "link"
        ? [{ type, attrs: { href: String(mark.attrs?.href ?? "") } }]
        : [{ type }];
    },
  );
}

const punctuation = (char: string) => /[\p{P}\p{S}]/u.test(char);
const entity = (char: string) => `&#${char.codePointAt(0)};`;
// Encode the indentation's first character so Markdown cannot treat an ordinary
// paragraph (or a line after a hard break) as an indented code block.
const paragraphIndent = (value: string) =>
  value.replace(/(^|\n)([ \t])/g, (_match, line, char) => line + entity(char));
const containsBlockCode = (node: RichNode): boolean =>
  node.type === "codeBlock" || (node.content ?? []).some(containsBlockCode);

// Pipe tables support a single paragraph's inline content and explicit hard
// breaks. Do not flatten additional paragraphs or arbitrary nested blocks.
const supportedTableCell = (cell: RichNode) =>
  (cell.content ?? []).length <= 1 &&
  (cell.content ?? []).every(
    (paragraph) =>
      paragraph.type === "paragraph" &&
      (paragraph.content ?? []).every(
        (inline) => inline.type === "text" || inline.type === "hardBreak",
      ),
  );

export function richMarkdown(
  root: RichNode,
  assets: Record<string, EmbeddedAsset> = {},
  resourceReferences = false,
): string {
  inspectRichDocument(root);
  const children = (n: RichNode) => {
    const runs: RichNode[] = [];
    for (const child of n.content ?? []) {
      if (child.type !== "text") {
        runs.push(child);
        continue;
      }
      if (!child.text) continue;
      const marks = exportedMarks(child);
      const previous = runs.at(-1);
      if (
        previous?.type === "text" &&
        JSON.stringify(previous.marks) === JSON.stringify(marks)
      )
        previous.text = (previous.text ?? "") + child.text;
      else runs.push({ ...child, marks });
    }
    return runs
      .map((run, index) => {
        if (run.type !== "text") return render(run);
        const previous = runs[index - 1],
          next = runs[index + 1];
        const chars = Array.from(run.text ?? "");
        // CommonMark checks raw source characters for delimiter flanking. A
        // character reference on the neighbour gives boundary punctuation a safe
        // delimiter without inserting spaces or changing any rendered text.
        const encodeStart =
          punctuationBoundary(previous, "end") && !/\s/.test(chars[0] ?? "");
        const encodeEnd =
          punctuationBoundary(next, "start") && !/\s/.test(chars.at(-1) ?? "");
        const escaped = chars
          .map((char, i) =>
            (i === 0 && encodeStart) || (i === chars.length - 1 && encodeEnd)
              ? entity(char)
              : escape(char),
          )
          .join("");
        return render(run, escaped);
      })
      .join("");
  };
  function punctuationBoundary(
    node: RichNode | undefined,
    side: "start" | "end",
  ) {
    if (node?.type !== "text") return false;
    // Inspect the actual outer delimiter's inner neighbour, including generated
    // delimiters: in ~~**text**~~ the stars, not the text, govern flanking.
    const value = render(node);
    const match =
      side === "start"
        ? /^\s*(~~|\*{1,3})([\s\S])/.exec(value)
        : /([\s\S])(~~|\*{1,3})\s*$/.exec(value);
    return !!match && punctuation(match[side === "start" ? 2 : 1]!);
  }
  function render(n: RichNode, escapedText?: string): string {
    switch (n.type) {
      case "doc":
        return children(n);
      case "text": {
        let value = escapedText ?? escape(n.text ?? "");
        for (const mark of exportedMarks(n)) {
          switch (mark.type) {
            case "bold":
              value = delimit(value, "**");
              break;
            case "italic":
              value = delimit(value, "*");
              break;
            case "strike":
              value = delimit(value, "~~");
              break;
            case "underline":
              value = `<u>${value}</u>`;
              break;
            case "code": {
              const fence = "`".repeat(
                Math.max(
                  0,
                  ...((n.text ?? "").match(/`+/g) ?? []).map((s) => s.length),
                ) + 1,
              );
              value = `${fence} ${n.text ?? ""} ${fence}`;
              break;
            }
            case "link": {
              const href = String(mark.attrs?.href ?? "");
              if (
                !/^(https?:|mailto:|#|\/documents\/)/i.test(href) &&
                !(
                  resourceReferences &&
                  /^(attachment:|file:|\/api\/client\/temporary-files\/)/i.test(
                    href,
                  )
                )
              )
                throw new Error("Unresolved or unsafe rich link");
              value = `[${value}](<${href.replaceAll(">", "%3E").replaceAll("\n", "%0A")}>)`;
              break;
            }
          }
        }
        return value;
      }
      case "paragraph":
        return paragraphIndent(children(n)) + "\n\n";
      case "heading":
        return (
          "#".repeat(Math.min(6, Math.max(1, Number(n.attrs?.level ?? 1)))) +
          " " +
          children(n) +
          "\n\n"
        );
      case "hardBreak":
        return "  \n";
      case "horizontalRule":
        return "\n---\n\n";
      case "blockquote":
        return (
          children(n)
            .trimEnd()
            .split("\n")
            .map((line) => "> " + line)
            .join("\n") + "\n\n"
        );
      case "codeBlock": {
        const text = (n.content ?? []).map((c) => c.text ?? "").join("");
        const fence = "`".repeat(
          Math.max(2, ...(text.match(/`+/g) ?? []).map((s) => s.length)) + 1,
        );
        const language = String(n.attrs?.language ?? "").replace(
          /[^a-zA-Z0-9_+-]/g,
          "",
        );
        return `${fence}${language}\n${text}\n${fence}\n\n`;
      }
      case "bulletList":
      case "orderedList":
      case "taskList": {
        return (
          (n.content ?? [])
            .map((item, index) => {
              const prefix =
                n.type === "orderedList"
                  ? `${Number(n.attrs?.start ?? 1) + index}. `
                  : n.type === "taskList"
                    ? `- [${item.attrs?.checked ? "x" : " "}] `
                    : "- ";
              // The checkbox belongs to the first paragraph, not the list
              // marker. Continuation blocks align after "- ", excluding it.
              const indent = " ".repeat(
                n.type === "taskList" ? 2 : prefix.length,
              );
              const lines = children(item).trimEnd().split("\n");
              return (
                prefix +
                lines.map((line, i) => (i ? indent : "") + line).join("\n")
              );
            })
            .join("\n") + "\n\n"
        );
      }
      case "listItem":
      case "taskItem":
        return children(n);
      case "table": {
        const rows = n.content ?? [];
        // Markdown has no merged-cell syntax. Expand the layout into a grid,
        // retaining each original cell's content once and blank covered cells.
        const cells: string[][] = [];
        for (let r = 0; r < rows.length; r++) {
          cells[r] ??= [];
          let c = 0;
          for (const cell of rows[r]!.content ?? []) {
            // Pipe tables cannot retain fenced block structure or its exact
            // newlines. Refuse conversion before flattening any cell content.
            if (containsBlockCode(cell))
              throw new RichMarkdownError("table_code_block_not_supported");
            if (!supportedTableCell(cell))
              throw new RichMarkdownError(
                "table_block_structure_not_supported",
              );
            while (cells[r]![c] !== undefined) c++;
            const colspan = Number(cell.attrs?.colspan ?? 1),
              rowspan = Number(cell.attrs?.rowspan ?? 1);
            if (
              !Number.isInteger(colspan) ||
              !Number.isInteger(rowspan) ||
              colspan < 1 ||
              rowspan < 1 ||
              colspan > 100 ||
              rowspan > 100 ||
              c + colspan > 200
            )
              throw new Error("Invalid table span");
            for (let y = r; y < r + rowspan; y++) {
              cells[y] ??= [];
              for (let x = c; x < c + colspan; x++) {
                if (cells[y]![x] !== undefined)
                  throw new Error("Overlapping table cells");
                cells[y]![x] =
                  y === r && x === c
                    ? children(cell)
                        .trim()
                        .replaceAll("|", "\\|")
                        .replace(/\n+/g, "<br>")
                    : "";
              }
            }
            c += colspan;
          }
        }
        if (!cells.length) return "";
        const width = Math.max(...cells.map((row) => row.length));
        const line = (row: string[]) =>
          "| " +
          Array.from({ length: width }, (_, i) => row[i] ?? "").join(" | ") +
          " |\n";
        return (
          line(cells[0]!) +
          line(Array(width).fill("---")) +
          cells.slice(1).map(line).join("") +
          "\n"
        );
      }
      case "tableRow":
      case "tableCell":
      case "tableHeader":
        return children(n);
      case "documentImage": {
        let url = String(n.attrs?.externalUrl ?? "");
        if (n.attrs?.fileId) {
          if (resourceReferences)
            return `![${escape(String(n.attrs?.alt ?? ""))}](attachment:${String(n.attrs.fileId)})\n\n`;
          const asset = assets[String(n.attrs.fileId)];
          if (!asset || !/^image\/(png|jpeg|gif|webp|avif)$/.test(asset.mime))
            throw new Error("Private image bytes required");
          const bytes = Buffer.from(asset.data, "base64");
          if (createHash("sha256").update(bytes).digest("hex") !== asset.sha256)
            throw new Error("Image checksum mismatch");
          url = `data:${asset.mime};base64,${asset.data}`;
        }
        if (!/^(https?:\/\/|data:image\/)/i.test(url))
          throw new Error("Unresolved image");
        return `![${escape(String(n.attrs?.alt ?? ""))}](<${url.replaceAll(">", "%3E")}>)\n\n`;
      }
      default:
        throw new Error(`Unsupported rich node: ${html(n.type)}`);
    }
  }
  return render(root);
}

export function richSnapshotMarkdown(
  source: { state: string; source_state_sha256: string },
  assets: Record<string, EmbeddedAsset> = {},
  resourceReferences = false,
): Uint8Array {
  const bytes = Buffer.from(source.state, "base64");
  if (
    createHash("sha256").update(bytes).digest("hex") !==
    source.source_state_sha256
  )
    throw new Error("Source snapshot checksum mismatch");
  return Buffer.from(
    richMarkdown(decodeRichState(bytes), assets, resourceReferences),
    "utf8",
  );
}

export function richConversionWarnings(
  source: { state: string },
  assets: Record<string, EmbeddedAsset & { warning?: string }> = {},
): string[] {
  const warnings = new Set<string>();
  function visit(n: RichNode) {
    if (
      ["tableCell", "tableHeader"].includes(n.type) &&
      (Number(n.attrs?.colspan ?? 1) > 1 || Number(n.attrs?.rowspan ?? 1) > 1)
    )
      warnings.add("merged_cells_expanded_to_grid");
    if (
      Object.entries(n.attrs ?? {}).some(
        ([key, value]) =>
          value != null &&
          [
            "textAlign",
            "blockBackgroundColor",
            "backgroundColor",
            "alignment",
            "width",
            "colwidth",
          ].includes(key),
      )
    )
      warnings.add("presentation_attributes_not_preserved");
    if (n.marks?.some((m) => ["textStyle", "highlight"].includes(m.type)))
      warnings.add("presentation_marks_not_preserved");
    if (n.type === "documentImage" && n.attrs?.fileId) {
      const warning = assets[String(n.attrs.fileId)]?.warning;
      if (warning) warnings.add(warning);
    }
    for (const child of n.content ?? []) visit(child);
  }
  visit(decodeRichState(Buffer.from(source.state, "base64")));
  return [...warnings].sort();
}
