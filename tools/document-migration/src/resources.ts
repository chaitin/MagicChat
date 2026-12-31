import type { BinaryFile } from "./binary-files.js";
import {
  fromMarkdown,
  type CompileContext,
  type Token,
} from "mdast-util-from-markdown";
import { createHash } from "node:crypto";

const hash = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex");
const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const fileReference = new RegExp(`^(?:attachment:|file:)(${uuid})$`, "i");
const temporaryRoute = new RegExp(
  `^(?:https?://[^/]+)?/api/client/temporary-files/(${uuid})(?:/content)?(?:[?#].*)?$`,
  "i",
);
const objectRoute = new RegExp(
  `^https?://[^/]+/(?:[^/]+/)?temporary-files/(?:standard/|large/)?\\d{4}/\\d{2}/\\d{2}/(${uuid})(?:[?#].*)?$`,
  "i",
);

export function resourceFileID(url: string): string | undefined {
  return (fileReference.exec(url) ??
    temporaryRoute.exec(url) ??
    objectRoute.exec(url))?.[1]?.toLowerCase();
}
export type ResourceReference = {
  key: string;
  url: string;
  image: boolean;
  name: string;
  // Destination bytes only; nested image/link labels must not overlap.
  start: number;
  end: number;
  definition: boolean;
  autolink: boolean;
};

// Parse destinations, never replace lookalike text in code, labels or titles.
export function resourceReferences(
  markdown: string,
  packagedURLs: Record<string, unknown> = {},
): ResourceReference[] {
  // Capture the parser's destination tokens before image-label children are
  // flattened into alt text. Code spans, escapes and nested brackets are then
  // resolved by CommonMark rather than by a second label scanner.
  const spans = new WeakMap<object, { start: number; end: number }>();
  function destination(this: CompileContext, token: Token) {
    const node = this.stack.at(-1)!;
    spans.set(node, { start: token.start.offset, end: token.end.offset });
    this.buffer();
  }
  const tree = fromMarkdown(markdown, {
    mdastExtensions: [
      {
        enter: {
          resourceDestinationString: destination,
          definitionDestinationString: destination,
        },
      },
    ],
  });
  const images = new Set<string>();
  const names = new Map<string, string>();
  const text = (node: any): string =>
    node.value ?? node.alt ?? (node.children ?? []).map(text).join("");
  function referenceUses(node: any) {
    if (node.type === "imageReference") images.add(node.identifier);
    if (["imageReference", "linkReference"].includes(node.type)) {
      const name = text(node);
      if (name && !names.has(node.identifier)) names.set(node.identifier, name);
    }
    for (const child of node.children ?? []) referenceUses(child);
  }
  referenceUses(tree);
  const result: ResourceReference[] = [];
  function visit(node: any) {
    const image =
      node.type === "image" ||
      (node.type === "definition" && images.has(node.identifier));
    if (
      ["image", "link", "definition"].includes(node.type) &&
      typeof node.url === "string"
    ) {
      const url: string = node.url;
      const id = resourceFileID(url);
      // HTTP links to pages remain links; image destinations must be uploaded.
      const fileLink =
        (!/^[a-z][a-z0-9+.-]*:/i.test(url) || /^https?:\/\//i.test(url)) &&
        /\.(?:pdf|docx?|xlsx?|pptx?|vsdx|zip|rar|7z|csv|txt|md|png|jpe?g|gif|webp|avif|mp[34]|webm)$/i.test(
          url.split(/[?#]/, 1)[0]!,
        );
      const packaged =
        Object.hasOwn(packagedURLs, url) &&
        (!/^[a-z][a-z0-9+.-]*:/i.test(url) || /^https?:\/\//i.test(url));
      if (id || /^data:/i.test(url) || image || fileLink || packaged) {
        const key = id ?? (/^data:/i.test(url) ? `data:${hash(url)}` : url);
        result.push({
          key,
          url,
          image,
          name:
            (node.type === "definition"
              ? names.get(node.identifier)
              : text(node)) || "resource",
          ...(spans.get(node) ?? {
            // Autolinks have no resourceDestinationString token.
            start: node.position.start.offset + 1,
            end: node.position.end.offset - 1,
          }),
          definition: node.type === "definition",
          autolink:
            node.type === "link" &&
            markdown[node.position.start.offset] === "<",
        });
      }
    }
    for (const child of node.children ?? []) visit(child);
  }
  visit(tree);
  return result;
}

export function rewriteResources(
  markdown: string,
  links: Record<string, string>,
): string {
  for (const ref of resourceReferences(markdown, links).sort(
    (a, b) => b.start - a.start,
  )) {
    const href = links[ref.key];
    if (!href) throw new Error("Missing uploaded resource mapping");
    const parsed = new URL(href, "https://migration.invalid");
    if (
      !/^\/studio\/api\/documents\/[a-f0-9]{32}\/(?:images|attachments)\/[a-f0-9]{32}$/.test(
        parsed.pathname,
      ) ||
      !["http:", "https:"].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash ||
      href.startsWith("//")
    )
      throw new Error("Invalid resource href");
    if (ref.autolink) {
      const label = ref.url.replace(
        /[\\[\]`*_<>&]/g,
        (char) => `&#${char.charCodeAt(0)};`,
      );
      markdown =
        markdown.slice(0, ref.start - 1) +
        `[${label}](${href})` +
        markdown.slice(ref.end + 1);
    } else
      markdown = markdown.slice(0, ref.start) + href + markdown.slice(ref.end);
  }
  return markdown;
}

export type ResourceAsset = {
  mime: string;
  sha256: string;
  warning?: string;
} & ({ data: string; file?: never } | { file: BinaryFile; data?: never });
export function resourceBytes(
  ref: ResourceReference,
  assets: Record<string, ResourceAsset> = {},
) {
  let asset = assets[ref.key];
  if (/^data:/i.test(ref.url)) {
    const match =
      /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([a-z0-9+/]*={0,2})$/i.exec(
        ref.url,
      );
    if (!match) throw new Error("Unsupported data resource");
    const bytes = Buffer.from(match[2]!, "base64");
    if (bytes.toString("base64") !== match[2])
      throw new Error("Invalid resource base64");
    asset = {
      mime: match[1]!.toLowerCase(),
      data: match[2]!,
      sha256: hash(bytes),
    };
  }
  if (!asset) throw new Error("Source resource bytes required");
  if (asset.file)
    throw new Error("File resource requires asynchronous file planning");
  const bytes = Buffer.from(asset.data, "base64");
  if (bytes.toString("base64") !== asset.data || hash(bytes) !== asset.sha256)
    throw new Error("Resource checksum mismatch");
  return {
    bytes,
    sha256: asset.sha256,
    ...resourceInfo(ref, asset.mime, bytes.length),
  };
}
export function resourceInfo(
  ref: ResourceReference,
  mime: string,
  size: number,
) {
  if (!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(mime))
    throw new Error("Invalid resource MIME");
  if (size > 500 * 1024 * 1024)
    throw new Error("Source resource exceeds 500 MiB");
  if (
    ref.image &&
    (!/^image\/(png|jpeg|gif|bmp|webp|avif)$/i.test(mime) ||
      !size ||
      size > 10 * 1024 * 1024)
  )
    throw new Error("Invalid image resource");
  const extensions: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/bmp": "bmp",
    "image/webp": "webp",
    "image/avif": "avif",
  };
  let name =
    ref.name
      .replace(/[\x00-\x1f\x7f/\\]/g, "_")
      .trim()
      .slice(0, 150) || "resource";
  const ext = extensions[mime];
  if (ref.image && ext && !new RegExp(`\\.${ext}$`, "i").test(name))
    name += `.${ext}`;
  return { mime, size, name };
}
