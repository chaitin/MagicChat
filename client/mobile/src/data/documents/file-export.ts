import { Directory, File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import type { AuthenticatedTarget } from "@/core/server-target";
import { documentSession } from "@/adapters/sdk/document-session";
import { documentDownloadFile } from "@/domain/document-download";
import type { WorkspaceExportContext } from "@/domain/document-workspace-export";
import {
  DOCUMENT_EXPORT_CHUNK_BYTES,
  DOCUMENT_EXPORT_MAX_BYTES,
} from "../../../../shared/document-file-export";
export class DocumentExportReceiver {
  private closed = false;
  private generation = 0;
  private queue: Promise<void> = Promise.resolve();
  private transfer: {
    id: string;
    documentId: string;
    format: "docx" | "md";
    size: number;
    written: number;
    index: number;
    directory: Directory;
    file: File;
    boundary: ReturnType<typeof documentSession>;
  } | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private starting = false;
  private failed = new Set<string>();
  private remember(id: unknown) {
    if (typeof id !== "string" || id.length > 80) return;
    this.failed.add(id);
    if (this.failed.size > 64)
      this.failed.delete(this.failed.values().next().value!);
  }
  constructor(
    private target: AuthenticatedTarget,
    private busy: () => boolean,
    private setBusy: (busy: boolean) => void,
  ) {}
  receive(
    raw: unknown,
    context: WorkspaceExportContext | null,
  ): Promise<boolean> {
    const id = (raw as { id?: unknown } | null)?.id;
    if (typeof id === "string" && this.failed.has(id))
      return Promise.resolve(false);
    const generation = this.generation;
    const work = this.queue
      .then(
        () =>
          generation === this.generation &&
          this.consume(raw, context, generation),
      )
      .catch((error) => {
        this.remember(id);
        if (
          generation === this.generation &&
          (this.starting || this.transfer?.id === id)
        )
          this.clear();
        throw error;
      });
    this.queue = work.then(
      () => undefined,
      () => undefined,
    );
    return work;
  }
  private clear() {
    clearTimeout(this.timer);
    const transfer = this.transfer;
    this.transfer = null;
    if (transfer?.directory.exists) transfer.directory.delete();
    if (transfer || this.starting) this.setBusy(false);
    this.starting = false;
  }
  reset() {
    this.generation++;
    this.clear();
  }
  close() {
    this.closed = true;
    this.reset();
  }
  private async consume(
    raw: unknown,
    context: WorkspaceExportContext | null,
    generation: number,
  ) {
    if (this.closed) return false;
    const message = raw as Record<string, unknown>;
    if (
      !message ||
      message.type !== "document-file-export" ||
      typeof message.id !== "string" ||
      !/^[a-z0-9-]{1,80}$/.test(message.id) ||
      !["document", "markdown"].includes(context?.documentType ?? "") ||
      message.documentId !== context?.documentId
    )
      throw new Error("文档导出来源无效");
    if (!context) throw new Error("文档导出上下文缺失");
    const format = context.documentType === "markdown" ? "md" : "docx";
    if (message.phase === "start") {
      if (this.transfer || this.busy())
        throw new Error("正在导出文件，请稍后重试");
      if (
        typeof message.name !== "string" ||
        message.name.length > 4096 ||
        !Number.isSafeInteger(message.size) ||
        Number(message.size) < (format === "docx" ? 4 : 0) ||
        Number(message.size) > DOCUMENT_EXPORT_MAX_BYTES
      )
        throw new Error("文档导出文件大小无效");
      this.starting = true;
      this.setBusy(true);
      const boundary = documentSession(this.target);
      if (!context.standalone) {
        const metadata = await boundary.read<{ file_type: string }>(
          context.documentId,
        );
        if (metadata?.file_type !== (format === "md" ? "md" : "rich"))
          throw new Error("文档格式已变更，请重新打开后导出");
      }
      if (
        this.closed ||
        generation !== this.generation ||
        !boundary.isCurrent()
      )
        throw new Error("账号或文档已切换，已停止导出");
      const directory = new Directory(
        Paths.cache,
        "document-exports",
        Date.now() + "-" + Math.random().toString(36).slice(2),
      );
      try {
        directory.create({ intermediates: true, idempotent: true });
        const output = documentDownloadFile(message.name, format);
        const file = new File(directory, output.name);
        file.create();
        this.transfer = {
          id: message.id,
          format,
          documentId: context.documentId,
          size: Number(message.size),
          written: 0,
          index: 0,
          directory,
          file,
          boundary,
        };
      } catch (error) {
        if (directory.exists) directory.delete();
        throw error;
      }
      this.starting = false;
    } else {
      if (message.phase === "error") throw new Error("文档导出失败，请重试");
      const t = this.transfer;
      if (
        !t ||
        t.id !== message.id ||
        t.documentId !== context.documentId ||
        t.format !== format
      )
        return false;
      if (!t.boundary.isCurrent()) throw new Error("账号已切换，已停止导出");
      if (message.phase === "chunk") {
        const data = message.base64;
        if (
          message.index !== t.index ||
          typeof data !== "string" ||
          data.length > 65536 ||
          data.length % 4 !== 0 ||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(data)
        )
          throw new Error("文档导出数据不完整");
        const bytes =
          (data.length * 3) / 4 -
          (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
        if (
          bytes !== Math.min(DOCUMENT_EXPORT_CHUNK_BYTES, t.size - t.written) ||
          (t.format === "docx" && t.index === 0 && !data.startsWith("UEsDB"))
        )
          throw new Error("文档导出文件格式无效");
        t.file.write(data, { encoding: "base64", append: t.index > 0 });
        t.written += bytes;
        t.index++;
      } else if (message.phase === "end") {
        if (t.written !== t.size) throw new Error("文档导出数据不完整");
        clearTimeout(this.timer);
        if (!(await Sharing.isAvailableAsync()))
          throw new Error("当前设备无法打开文件面板");
        if (
          this.closed ||
          generation !== this.generation ||
          !t.boundary.isCurrent()
        )
          throw new Error("账号已切换，已停止导出");
        const output = documentDownloadFile("document", t.format);
        await Sharing.shareAsync(t.file.uri, {
          mimeType: output.mimeType,
          UTI: output.UTI,
        });
        this.clear();
        return true;
      } else if (message.phase === "error")
        throw new Error("文档导出失败，请重试");
      else throw new Error("文档导出消息无效");
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.transfer) this.remember(this.transfer.id);
      this.clear();
    }, 30000);
    return true;
  }
}
