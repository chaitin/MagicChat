import { parseDocumentLink } from "./document-workspace.ts";
// Presentation consumes normalized public shapes without importing a protocol parser.
export type DocumentFormat =
  | "document" | "rich" | "spreadsheet" | "presentation" | "markdown"
  | "docx" | "xlsx" | "pptx" | "md" | "pdf" | "diagram";
export type DocumentSource = "native" | "upload";
export type DocumentCardMetadata = { format?: DocumentFormat; source?: DocumentSource };
type MeetingReference = {
  purpose: string;
  kind?: string;
  media_mode?: string;
  duration_seconds?: number;
};
export type ResourceCardPresentation = {
  icon:
    | "document"
    | "table"
    | "slides"
    | "markdown"
    | "pdf"
    | "diagram"
    | "video"
    | "phone";
  tone:
    | "blue"
    | "green"
    | "orange"
    | "purple"
    | "destructive"
    | "indigo"
    | "neutral";
  label: string;
  badge: string;
  action: string;
  detail?: string;
};
const catalog = {
  document: ["document", "blue", "在线文档", "在线"],
  rich: ["document", "blue", "在线文档", "在线"],
  docx: ["document", "blue", "Word 文档", "DOCX"],
  spreadsheet: ["table", "green", "在线表格", "在线"],
  xlsx: ["table", "green", "Excel 表格", "XLSX"],
  presentation: ["slides", "orange", "在线幻灯片", "在线"],
  pptx: ["slides", "orange", "PowerPoint 演示文稿", "PPTX"],
  markdown: ["markdown", "purple", "Markdown 文档", "MD"],
  md: ["markdown", "purple", "Markdown 文档", "MD"],
  pdf: ["pdf", "destructive", "PDF 文档", "PDF"],
  diagram: ["diagram", "indigo", "图表文档", "图表"],
} as const;
export function documentCardPresentation(
  card: { url: string; description: string } & DocumentCardMetadata,
): ResourceCardPresentation | undefined {
  let format = card.format && Object.hasOwn(catalog, card.format) ? card.format : undefined;
  if (!format && parseDocumentLink(card.url)) {
    const byLabel = Object.entries(catalog).find(
      ([, data]) => data[2] === card.description.trim(),
    );
    format = byLabel?.[0] as DocumentFormat | undefined;
    format ??= parseDocumentLink(card.url)?.documentType as
      | DocumentFormat
      | undefined;
    if (!format)
      return {
        icon: "document",
        tone: "blue",
        label: "文档",
        badge: "文档",
        action: "打开文档",
      };
  }
  if (!format) return;
  let [icon, tone, label, badge]: [
    ResourceCardPresentation["icon"],
    ResourceCardPresentation["tone"],
    string,
    string,
  ] = [...catalog[format]];
  if (card.source === "native") {
    if (icon === "document") label = "在线文档";
    if (icon === "table") label = "在线表格";
    if (icon === "slides") label = "在线幻灯片";
    if (["document", "table", "slides"].includes(icon)) badge = "在线";
  } else if (card.source === "upload") {
    if (icon === "document") {
      label = "Word 文档";
      badge = "DOCX";
    }
    if (icon === "table") {
      label = "Excel 表格";
      badge = "XLSX";
    }
    if (icon === "slides") {
      label = "PowerPoint 演示文稿";
      badge = "PPTX";
    }
  }
  const detail = card.description.trim();
  return {
    icon,
    tone,
    label,
    badge,
    action: "打开文档",
    ...(detail && !Object.values(catalog).some((data) => data[2] === detail)
      ? { detail }
      : {}),
  };
}
export function meetingCardPresentation(
  reference: MeetingReference,
  content: string,
): ResourceCardPresentation {
  const video = reference.media_mode
    ? reference.media_mode === "video"
    : content.includes("视频");
  const call = reference.kind
    ? reference.kind === "call"
    : reference.purpose === "call_started" ||
      (content.includes("通话") && !content.includes("会议"));
  const ended = reference.purpose === "session_ended";
  const duration = reference.duration_seconds;
  const time =
    duration === undefined
      ? undefined
      : `${String(Math.floor(duration / 60)).padStart(2, "0")}:${String(duration % 60).padStart(2, "0")}`;
  return {
    icon: video ? "video" : "phone",
    tone: ended ? "neutral" : video ? "indigo" : "blue",
    label: `${video ? "视频" : "语音"}${call ? "通话" : "会议"}`,
    badge: ended ? "已结束" : call ? "通话邀请" : "会议邀请",
    action: ended ? "查看记录" : call ? "打开通话" : "打开会议",
    detail: ended && time ? `通话时长 ${time}` : content,
  };
}
