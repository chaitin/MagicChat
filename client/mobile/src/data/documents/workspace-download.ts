import { Directory, File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { copyAsync } from "expo-file-system/legacy";
import type { DocumentAccess } from "@/adapters/sdk/document-session";
import {
  documentDownloadFile,
  type DownloadDocumentMetadata,
} from "@/domain/document-download";

export function isWorkspaceDownload(
  raw: string,
  serverUrl: string,
  editorOrigin: string | null,
) {
  try {
    const url = new URL(raw),
      server = new URL(serverUrl);
    if (
      url.username ||
      url.password ||
      !["https:", "http:"].includes(url.protocol)
    )
      return false;
    if (url.origin === editorOrigin && url.pathname.startsWith("/cache/files/"))
      return true;
    const same =
      url.origin === server.origin ||
      (["localhost", "127.0.0.1"].includes(server.hostname) &&
        url.hostname === server.hostname &&
        url.protocol === "http:");
    return (
      same &&
      /^\/api\/client\/documents\/[0-9a-f-]+\/(download|original)$/.test(
        url.pathname,
      )
    );
  } catch {
    return false;
  }
}
export async function downloadWorkspaceFile(
  access: DocumentAccess,
  raw: string,
  editorOrigin: string | null,
) {
  const target = access.target;
  if (!isWorkspaceDownload(raw, target.url, editorOrigin))
    throw new Error("文件下载地址无效");
  const boundary = access.capture();
  const url = new URL(raw);
  const document =
    /^\/api\/client\/documents\/([0-9a-f-]+)\/(download|original)$/.exec(
      url.pathname,
    );
  // A local development workspace can run on another port. Its API links are
  // paths only: send account credentials exclusively to the session server.
  const downloadURL = document
    ? new URL(url.pathname + url.search, target.url).href
    : url.href;
  let output;
  if (document) {
    const metadata = await boundary.read<DownloadDocumentMetadata>(document[1]);
    if (!metadata) throw new Error("下载文档信息缺失");
    output = documentDownloadFile(
      metadata.title,
      document[2] === "original"
        ? metadata.original_file_type || metadata.file_type
        : metadata.file_type,
    );
  } else {
    const suffix =
      url.pathname.match(/\/output\.([a-z0-9]+)(?:\/|$)/i)?.[1] ??
      url.searchParams.get("format");
    if (!suffix) throw new Error("下载地址缺少文档格式");
    output = documentDownloadFile("document", suffix);
  }
  if (!boundary.isCurrent()) throw new Error("账号已切换，已停止导出");
  const directory = new Directory(
    Paths.cache,
    "document-exports",
    `${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  directory.create({ intermediates: true, idempotent: true });
  const file = new File(directory, output.name);
  try {
    if (document) {
      const transfer = await boundary.download(
        document[1],
        document[2] === "original",
      );
      try {
        boundary.check();
        await copyAsync({ from: transfer.uri, to: file.uri });
      } finally {
        await transfer.release();
      }
    } else await File.downloadFileAsync(downloadURL, file, { headers: {} });
    if (!boundary.isCurrent()) throw new Error("账号已切换，已停止导出");
    if (!(await Sharing.isAvailableAsync()))
      throw new Error("当前设备无法打开分享面板");
    if (!boundary.isCurrent()) throw new Error("账号已切换，已停止导出");
    await Sharing.shareAsync(file.uri, {
      mimeType: output.mimeType,
      UTI: output.UTI,
    });
  } finally {
    if (directory.exists) directory.delete();
  }
}
