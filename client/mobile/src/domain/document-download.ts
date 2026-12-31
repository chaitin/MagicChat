export type DownloadDocumentMetadata = {
  title: string;
  file_type: string;
  original_file_type?: string;
};

const formats: Record<string, { mimeType: string; UTI?: string }> = {
  docx: {
    mimeType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    UTI: "org.openxmlformats.wordprocessingml.document",
  },
  doc: { mimeType: "application/msword", UTI: "com.microsoft.word.doc" },
  xlsx: {
    mimeType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    UTI: "org.openxmlformats.spreadsheetml.sheet",
  },
  xls: { mimeType: "application/vnd.ms-excel", UTI: "com.microsoft.excel.xls" },
  pptx: {
    mimeType:
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    UTI: "org.openxmlformats.presentationml.presentation",
  },
  ppt: {
    mimeType: "application/vnd.ms-powerpoint",
    UTI: "com.microsoft.powerpoint.ppt",
  },
  pdf: { mimeType: "application/pdf", UTI: "com.adobe.pdf" },
  md: { mimeType: "text/markdown", UTI: "net.daringfireball.markdown" },
  json: { mimeType: "application/json", UTI: "public.json" },
  csv: { mimeType: "text/csv", UTI: "public.comma-separated-values-text" },
  txt: { mimeType: "text/plain", UTI: "public.plain-text" },
  vsdx: { mimeType: "application/vnd.ms-visio.drawing" },
  rtf: { mimeType: "application/rtf", UTI: "public.rtf" },
  odt: { mimeType: "application/vnd.oasis.opendocument.text" },
  ods: { mimeType: "application/vnd.oasis.opendocument.spreadsheet" },
  odp: { mimeType: "application/vnd.oasis.opendocument.presentation" },
};

export function documentDownloadFile(title: string, format: string) {
  const extension = format === "rich" ? "json" : format.toLowerCase();
  if (!/^[a-z0-9]{1,10}$/.test(extension)) throw new Error("文档下载格式无效");
  const suffix = `.${extension}`;
  let base = title
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, "_")
    .replace(/^\.+|[. ]+$/g, "");
  if (base.toLowerCase().endsWith(suffix)) base = base.slice(0, -suffix.length);
  // Iterate code points so UTF-8 truncation never splits a surrogate pair.
  // Android and other common filesystems limit each component to 255 bytes.
  const budget = 255 - suffix.length;
  let truncated = "",
    bytes = 0;
  for (const point of base) {
    const code = point.codePointAt(0)!;
    const size = code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
    if (bytes + size > budget) break;
    truncated += point;
    bytes += size;
  }
  const name = `${truncated.replace(/[. ]+$/g, "") || "document"}${suffix}`;
  return {
    name,
    ...(formats[extension] ?? { mimeType: "application/octet-stream" }),
  };
}
