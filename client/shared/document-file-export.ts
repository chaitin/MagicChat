export const DOCUMENT_EXPORT_MAX_BYTES = 50 * 1024 * 1024;
export const DOCUMENT_EXPORT_CHUNK_BYTES = 48 * 1024;

// Keep provider code as a literal: Metro transforms must not introduce host-only
// async/spread helpers into JavaScript evaluated in an isolated iframe.
export function documentBlobExportScript(
  editorOrigin: string | null,
  serverUrl: string,
): string {
  return String.raw`(function install(options) {
    const standalone = parent === window;
    if (!options.editorOrigin ||
        location.origin !== options.editorOrigin ||
        (standalone ? !location.pathname.startsWith("/studio/") || !window.ReactNativeWebView :
          location.pathname !== "/studio/" ||
          !["doc", "md"].some((key) => new URL(location.href).searchParams.has(key))) ||
        window.__magicchatFileExport)
        return;
    window.__magicchatFileExport = true;
    const legacyExtension = new URL(location.href).searchParams.has("md") ? ".md" : ".docx";
    const server = new URL(options.serverUrl);
    let parentOrigin = "";
    let acknowledgement = null;
    window.addEventListener("message", (event) => {
        if (event.source !== parent)
            return;
        if (event.data?.type === "magicchat-file-export-ack") {
            if (event.origin !== parentOrigin || !acknowledgement ||
                event.data.id !== acknowledgement.id || event.data.index !== acknowledgement.index) return;
            const pending = acknowledgement;
            acknowledgement = null;
            clearTimeout(pending.timer);
            if (event.data.ok === true) pending.resolve();
            else pending.reject(new Error("原生文件接收失败，请重试"));
            return;
        }
        if (event.data?.type !== "magicchat-file-export-config") return;
        const origin = new URL(event.origin);
        if (origin.origin !== server.origin &&
            !(["localhost", "127.0.0.1"].includes(server.hostname) &&
                origin.hostname === server.hostname &&
                origin.protocol === "http:"))
            return;
        parentOrigin = event.origin;
    });
    const ready = () => parent.postMessage({ type: "magicchat-file-export-ready" }, "*");
    if (!standalone) ready();
    if (standalone) window.addEventListener("magicchat-native-file-export-ack", (event) => {
        const data = event.detail;
        if (!acknowledgement || data?.id !== acknowledgement.id || data.index !== acknowledgement.index) return;
        const pending = acknowledgement;
        acknowledgement = null;
        clearTimeout(pending.timer);
        if (data.ok === true) pending.resolve();
        else pending.reject(new Error("原生文件接收失败，请重试"));
    });
    const objects = new Map();
    const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (blob) => {
        const url = create(blob);
        if (blob instanceof Blob)
            objects.set(url, blob);
        return url;
    };
    URL.revokeObjectURL = (url) => {
        objects.delete(url);
        revoke(url);
    };
    let busy = false;
    const click = HTMLAnchorElement.prototype.click;
    function capture(anchor) {
        const page = new URL(location.href);
        const standaloneId = /^\/studio\/docs\/([a-f0-9]{32})\/?$/.exec(page.pathname)?.[1] ??
          (page.pathname === "/studio/" ? page.searchParams.get("doc") ?? page.searchParams.get("md") : null);
        const extension = standalone ? (/\.md$/i.test(anchor.download) ? ".md" : ".docx") : legacyExtension;
        if ((standalone && !/^[a-f0-9]{32}$/.test(standaloneId ?? "")) ||
            !anchor.href.startsWith("blob:") ||
            !anchor.download.toLowerCase().endsWith(extension))
            return false;
        if (busy)
            return true;
        busy = true;
        const blob = objects.get(anchor.href);
        const id = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
        const send = (data) => {
            if (standalone) {
                if (location.href !== page.href) throw new Error("文档已切换");
                window.ReactNativeWebView.postMessage(JSON.stringify({ ...data, type: "document-file-export", standalone: true,
                    documentId: standaloneId, documentType: extension === ".md" ? "markdown" : "document", pageUrl: page.href, id }));
            } else parent.postMessage({ ...data, type: "magicchat-file-export", id }, parentOrigin);
        };
        // One block in flight: slow native metadata/storage must not queue the
        // whole file as Base64 messages in either JS runtime.
        const sendConfirmed = (data, index) => new Promise((resolve, reject) => {
            const pending = { id, index, resolve, reject, timer: null };
            acknowledgement = pending;
            pending.timer = setTimeout(() => {
                if (acknowledgement === pending) acknowledgement = null;
                reject(new Error("原生文件接收超时，请重试"));
            }, 30000);
            send(data);
        });
        void (async () => {
            if (!standalone && !parentOrigin) {
                ready();
                await new Promise((resolve) => setTimeout(resolve, 100));
            }
            if (!standalone && !parentOrigin)
                throw new Error("导出通道尚未连接，请重试");
            const file = blob ?? (await (await fetch(anchor.href)).blob());
            if ((extension === ".docx" && file.size < 4) || file.size > options.maxBytes)
                throw new Error("文档导出文件为空或超过 50 MiB");
            await sendConfirmed({ phase: "start", name: anchor.download, size: file.size }, -1);
            for (let offset = 0, index = 0; offset < file.size; offset += options.chunkBytes, index++) {
                const base64 = await new Promise((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(String(reader.result).split(",")[1]);
                    reader.onerror = () => reject(new Error("读取 文档导出文件失败"));
                    reader.readAsDataURL(file.slice(offset, offset + options.chunkBytes));
                });
                await sendConfirmed({ phase: "chunk", index, base64 }, index);
            }
            send({ phase: "end" });
        })()
            .catch((error) => {
            if ((standalone && location.href === page.href) || parentOrigin)
                send({
                    phase: "error",
                    message: error instanceof Error ? error.message : "文档导出失败",
                });
        })
            .finally(() => {
            busy = false;
        });
        return true;
    }
    HTMLAnchorElement.prototype.click = function () {
        if (!capture(this))
            click.call(this);
    };
    document.addEventListener("click", (event) => {
        const anchor = event.target instanceof Element ? event.target.closest("a") : null;
        if (anchor instanceof HTMLAnchorElement && capture(anchor)) {
            event.preventDefault();
            event.stopImmediatePropagation();
        }
    }, true);
})(${JSON.stringify({ editorOrigin, serverUrl, maxBytes: DOCUMENT_EXPORT_MAX_BYTES, chunkBytes: DOCUMENT_EXPORT_CHUNK_BYTES })});true;`;
}
