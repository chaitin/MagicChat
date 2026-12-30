import type { AuthenticatedTarget } from "@/core/server-target";

export type ApplicationAccess = {
  currentCycle(): number;
  read(
    operation: string,
    value: string | null,
    signal: AbortSignal,
  ): Promise<string>;
  releaseFile(uri: string): Promise<void>;
};
export function createDocumentAccess(
  target: AuthenticatedTarget,
  access: ApplicationAccess,
) {
  return {
    target: Object.freeze({ ...target }),
    capture() {
      const cycle = access.currentCycle();
      const isCurrent = () => {
        try {
          return access.currentCycle() === cycle;
        } catch {
          return false;
        }
      };
      const check = () => {
        if (!isCurrent()) throw Error("account_changed");
      };
      return {
        isCurrent,
        check,
        async read<T>(
          id: string,
          signal = new AbortController().signal,
        ): Promise<T> {
          check();
          const raw = await access.read("documentMetadata", id, signal);
          check();
          const envelope = JSON.parse(raw);
          if (envelope.success !== true || !envelope.data)
            throw Error("document_unavailable");
          return envelope.data as T;
        },
        async download(
          id: string,
          original: boolean,
          signal = new AbortController().signal,
        ) {
          check();
          const uri = await access.read(
            original ? "documentOriginal" : "documentDownload",
            id,
            signal,
          );
          try {
            check();
          } catch (error) {
            await access.releaseFile(uri);
            throw error;
          }
          return { uri, release: () => access.releaseFile(uri) };
        },
      };
    },
  };
}
export type DocumentAccess = ReturnType<typeof createDocumentAccess>;
export type DocumentLease = ReturnType<DocumentAccess["capture"]>;
