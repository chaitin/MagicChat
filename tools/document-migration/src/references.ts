import { fromMarkdown } from "mdast-util-from-markdown";
import MarkdownIt from "markdown-it";
import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import {
  decodeRichState,
  inspectRichDocument,
  type RichNode,
} from "./docx-converter.js";
import type { Source } from "./migration.js";
import { exportSnapshot } from "./snapshot-export.js";
import { resourceReferences, resourceFileID } from "./resources.js";
import { readFile } from "node:fs/promises";
import { checkedFile } from "./binary-files.js";
import { MAX_SOURCE_JSON_BYTES } from "./source-json.js";

const htmlParser = new MarkdownIt({ html: true, linkify: false });

export function imageIDs(source: Source): string[] {
  const ids = new Set<string>();
  for (const d of source.documents) {
    if (d.remote) continue;
    if (d.state && d.document_type === "document") {
      for (const image of inspectRichDocument(
        decodeRichState(Buffer.from(d.state, "base64")),
      ).images)
        if (image.startsWith("file:")) ids.add(image.slice(5));
    }
  }
  return [...ids].sort();
}

// Includes attachments and original Markdown images, not only rich fileId nodes.
export async function resourceIDs(
  source: Source,
  sourceRoot?: string,
): Promise<string[]> {
  const ids = new Set(imageIDs(source));
  for (const d of source.documents) {
    if (d.remote || d.kind !== "document") continue;
    let body = d.markdown;
    if (d.state) {
      if (d.document_type === "document") {
        // Inspect references without rendering; conversion failures must still
        // be recorded as blockers alongside the frozen source in the package.
        function visit(node: RichNode) {
          if (
            node.type === "documentImage" &&
            !node.attrs?.fileId &&
            typeof node.attrs?.externalUrl === "string"
          ) {
            const id = resourceFileID(node.attrs.externalUrl);
            if (id) ids.add(id);
          }
          for (const mark of node.marks ?? []) {
            if (mark.type === "link" && typeof mark.attrs?.href === "string") {
              const id = resourceFileID(mark.attrs.href);
              if (id) ids.add(id);
            }
          }
          for (const child of node.content ?? []) visit(child);
        }
        visit(decodeRichState(Buffer.from(d.state, "base64")));
        continue;
      }
      try {
        body = Buffer.from((await exportSnapshot(d)).data).toString("utf8");
      } catch {
        continue;
      } // exportPackage retains the source and conversion blocker.
    } else if (d.binary && d.format === "md") {
      if (!sourceRoot)
        throw new Error(
          "Source file directory required for Markdown resource discovery",
        );
      if (
        source.binary_storage !== "files-v1" ||
        d.file !== undefined ||
        d.markdown !== undefined
      )
        throw new Error("Ambiguous binary Markdown source");
      if (d.binary.size > MAX_SOURCE_JSON_BYTES)
        throw new Error("Source Markdown exceeds 256 MiB");
      const file = await checkedFile(sourceRoot, d.binary);
      body = new TextDecoder("utf-8", { fatal: true }).decode(
        await readFile(file.absolute),
      );
    } else if (d.file && d.format === "md")
      body = Buffer.from(d.file, "base64").toString("utf8");
    for (const ref of resourceReferences(body ?? "", source.assets)) {
      const id = resourceFileID(ref.url);
      if (id) ids.add(id);
    }
  }
  return [...ids].sort();
}

// External links retain their source spelling. Only known internal resource
// routes need ID rewriting; embedded data images carry no expiring credentials.
export function referenceProblems(body: string): string[] {
  const problems = new Set<string>();
  function inspectURL(raw: string) {
    const url = raw.trim().replace(/[\t\n\r]/g, "");
    if (
      /^(?:file:|blob:|attachment:)/i.test(url) ||
      /\/(?:api\/client\/(?:temporary-files|documents)|documents\/(?:document|markdown)\/)/i.test(
        url,
      )
    )
      problems.add("internal_reference_resolution_required");
    if (/^(?:javascript|vbscript):/i.test(url))
      problems.add("unsafe_embedded_content");
    for (const match of url.matchAll(/data:([^;,\s]+)[;,]/gi))
      if (!/^image\/(?:png|jpeg|gif|webp|avif)$/i.test(match[1]!))
        problems.add("unsupported_data_resource");
  }
  for (const { url } of destinations(body)) inspectURL(url);
  function inspectHTML(node: DefaultTreeAdapterTypes.Node) {
    if ("attrs" in node) {
      if (["img", "source"].includes(node.tagName))
        problems.add("html_resource_migration_required");
      // Raw HTML references are deliberately blocked, rather than rewritten by
      // the Markdown-link rewriter. HTML parsing decodes attribute entities and
      // handles quoted, unquoted, mixed-case and srcset spellings consistently.
      for (const attribute of node.attrs) inspectURL(attribute.value);
      if (node.tagName === "template" && "content" in node)
        inspectHTML((node as DefaultTreeAdapterTypes.Template).content);
    }
    if ("childNodes" in node)
      for (const child of node.childNodes) inspectHTML(child);
  }
  function inspect(node: any) {
    if (node.type === "html_inline" || node.type === "html_block") {
      if (
        /<\s*(script|iframe|video|audio|object|embed)\b/i.test(node.content) ||
        /(?:javascript|vbscript|file|blob):/i.test(node.content)
      )
        problems.add("unsafe_embedded_content");
      inspectHTML(parseFragment(node.content));
    }
    for (const child of node.children ?? []) inspect(child);
  }
  // Match the Markdown renderer's HTML recognition (including unquoted URL
  // attributes), while keeping escaped text and fenced/inline code inert.
  for (const token of htmlParser.parse(body, {})) inspect(token);
  return [...problems];
}

const legacyDocument =
  /(?:https?:\/\/[^\s/<>()[\]]+)?\/documents\/(?:document|markdown)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\?[^\s<>()[\]#]*)?(?:#[^\s<>()[\]]*)?/gi;
type Destination = {
  start: number;
  end: number;
  url: string;
  definition: boolean;
};
function destinations(body: string): Destination[] {
  const found: Destination[] = [];
  function visit(node: any) {
    if (
      ["link", "image", "definition"].includes(node.type) &&
      typeof node.url === "string" &&
      node.position
    )
      found.push({
        start: node.position.start.offset,
        end: node.position.end.offset,
        url: node.url,
        definition: node.type === "definition",
      });
    for (const child of node.children ?? []) visit(child);
  }
  visit(fromMarkdown(body));
  return found;
}
export function documentReferences(body: string): string[] {
  return [
    ...new Set(
      destinations(body).flatMap((d) =>
        [...d.url.matchAll(legacyDocument)].map((match) => match[1]!),
      ),
    ),
  ];
}
export function rewriteDocumentReferences(
  body: string,
  mapping: Record<string, string>,
): string {
  for (const d of destinations(body).sort((a, b) => b.start - a.start)) {
    const matches = [...d.url.matchAll(legacyDocument)];
    if (!matches.length) continue;
    if (matches.length !== 1 || matches[0]![0] !== d.url)
      throw new Error("Ambiguous internal reference");
    const id = matches[0]![1]!;
    const target = mapping[id];
    if (!target) throw new Error("Unresolved document reference");
    const url = new URL(target);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      throw new Error("Invalid target document URL");
    const segment = body.slice(d.start, d.end);
    // The parser exposes CommonMark <URL> autolinks as link nodes too. They
    // have no label/destination boundary; replace the URL inside the brackets.
    if (!d.definition && segment.startsWith("<") && segment.endsWith(">")) {
      body =
        body.slice(0, d.start) +
        `<${url.origin + url.pathname}>` +
        body.slice(d.end);
      continue;
    }
    const boundary = d.definition
      ? segment.indexOf("]:") + 2
      : segment.lastIndexOf("](") + 2;
    if (boundary < 2) throw new Error("Unsupported internal link syntax");
    const prefix = segment.slice(0, boundary);
    const suffix = segment.slice(boundary);
    const replaced = suffix.replace(legacyDocument, url.origin + url.pathname);
    if (replaced === suffix && d.url !== url.origin + url.pathname)
      throw new Error("Unsupported escaped internal URL");
    body = body.slice(0, d.start) + prefix + replaced + body.slice(d.end);
  }
  return body;
}
