import MarkdownIt from "markdown-it";

const parser = new MarkdownIt({ html: true, linkify: false });
// Compare parsed structure, text, marks, code and exact link/image destinations.
// Markdown delimiter choices and link angle brackets are not content changes.
export function markdownStructure(value: string): string {
  const tokens = parser.parse(value.replace(/\r\n/g, "\n"), {});
  function canonical(token: any): unknown {
    const attributes = (token.attrs ?? [])
      .filter(([key]: string[]) => !["class"].includes(key!))
      .sort(([a]: string[], [b]: string[]) => a!.localeCompare(b!));
    return {
      type: token.type,
      tag: token.tag,
      nesting: token.nesting,
      attrs: attributes,
      content: token.type === "inline" ? undefined : token.content,
      info: token.info?.trim() || undefined,
      children: token.children?.map(canonical),
    };
  }
  return JSON.stringify(tokens.map(canonical));
}
