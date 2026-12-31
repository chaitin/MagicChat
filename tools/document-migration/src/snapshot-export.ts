import { createHash } from "node:crypto";
import * as Y from "yjs";
import {
  convertRichDocument,
  decodeRichState,
  type ConversionReport,
  type ImageAsset,
} from "./docx-converter.js";

export type SnapshotExport = {
  format: "markdown" | "docx";
  data: Uint8Array;
  report?: ConversionReport;
};

// Export a frozen source snapshot without contacting a document service or
// publishing a project binding. Callers retain ownership of source data.
export async function exportSnapshot(
  source: unknown,
  assets = new Map<string, ImageAsset>(),
): Promise<SnapshotExport> {
  if (
    !source ||
    typeof source !== "object" ||
    !("state" in source) ||
    typeof source.state !== "string" ||
    !("source_state_sha256" in source) ||
    typeof source.source_state_sha256 !== "string" ||
    !("document_type" in source)
  )
    throw new Error("Invalid legacy document snapshot");
  const state = Buffer.from(source.state, "base64");
  if (
    createHash("sha256").update(state).digest("hex") !==
    source.source_state_sha256
  )
    throw new Error("Source snapshot checksum mismatch");
  if (source.document_type === "markdown") {
    const document = new Y.Doc();
    try {
      Y.applyUpdate(document, state);
      return {
        format: "markdown",
        data: Buffer.from(document.getText("markdown").toString(), "utf8"),
      };
    } finally {
      document.destroy();
    }
  }
  if (source.document_type === "document") {
    const result = await convertRichDocument(decodeRichState(state), assets);
    return { format: "docx", data: result.data, report: result.report };
  }
  throw new Error("Unsupported legacy document type");
}
