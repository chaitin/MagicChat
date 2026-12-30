import type { Target } from "@magicchat/client-sdk";

export type SpeechSocket = Pick<
  WebSocket,
  | "binaryType"
  | "bufferedAmount"
  | "close"
  | "onclose"
  | "onerror"
  | "onmessage"
  | "readyState"
  | "send"
>;
type Frame = { id: string; frame: string; stream?: string };

export interface SDKModule {
  accountKey(server: string, url: string, user: string): Promise<string>;
  releaseAppFile?(uri: string): Promise<void>;
  readAppData?(
    id: string,
    operation: string,
    value: string | null,
  ): Promise<string>;
  listAccounts(): Promise<string>;
  canOpenOffline?(key: string): Promise<boolean>;
  loadAccount(key: string): Promise<string | null>;
  saveAccount(key: string, metadata: string): Promise<void>;
  removeAccount(key: string, forget: boolean): Promise<void>;
  logoutSaved?(key: string, lastUsedAt: number): Promise<boolean>;
  openEngine(
    id: string,
    server: string,
    url: string,
    user: string,
    session: string | null,
  ): Promise<void>;
  post(id: string, frame: string): Promise<void>;
  close(id: string): Promise<void>;
  release(id: string): Promise<void>;
  addListener(
    name: "onFrame" | "onSpeech",
    callback: (event: Frame) => void,
  ): { remove(): void };
  openSpeech?(id: string, stream: string): Promise<void>;
  writeSpeech?(id: string, stream: string, pcm: Uint8Array): Promise<void>;
  closeSpeech?(id: string, stream: string): Promise<void>;
}

let sequence = 0;
export function createBridge(native: SDKModule) {
  let unconfirmed = false;
  type Instance = { id: string; stop?: () => void; lifetime: AbortController };
  const engines = new Map<string, Instance>();
  const scope = (target: Target) =>
    JSON.stringify([target.serverId, target.serverUrl, target.userId]);
  return {
    releaseAppFile: (uri: string) =>
      native.releaseAppFile?.(uri) ?? Promise.resolve(),
    async pkce() {
      const Crypto = await import("expo-crypto");
      const verifier =
        Crypto.randomUUID().replaceAll("-", "") +
        Crypto.randomUUID().replaceAll("-", "");
      const challenge = (
        await Crypto.digestStringAsync(
          Crypto.CryptoDigestAlgorithm.SHA256,
          verifier,
          { encoding: Crypto.CryptoEncoding.BASE64 },
        )
      )
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replace(/=+$/, "");
      return { verifier, challenge };
    },
    // 只绑定一次打开的原生实例。同一账号重登也不能让旧读取器借用新会话。
    appReader(target: Target) {
      const key = scope(target);
      const engine = engines.get(key);
      return async (
        operation: string,
        value: string | null,
        signal: AbortSignal,
      ): Promise<string> => {
        const stale = () =>
          Object.assign(Error("account_changed"), { code: "account_changed" });
        if (
          !engine ||
          engines.get(key) !== engine ||
          engine.lifetime.signal.aborted
        )
          throw stale();
        if (!native.readAppData) throw Error("native_upgrade_required");
        if (
          (operation === "documentDownload" ||
            operation === "documentOriginal") &&
          !native.releaseAppFile
        )
          throw Error("native_upgrade_required");
        if (signal.aborted) throw Error("cancelled");
        const lifetime = engine.lifetime.signal;
        let cancel!: () => void, changed!: () => void;
        const stopped = new Promise<never>((_, reject) => {
          cancel = () => reject(Error("cancelled"));
          changed = () => reject(stale());
          signal.addEventListener("abort", cancel, { once: true });
          lifetime.addEventListener("abort", changed, { once: true });
        });
        const download =
          operation === "documentDownload" || operation === "documentOriginal";
        const pending = native.readAppData(engine.id, operation, value);
        let delivered = false;
        let settled = false;
        let returned: string | undefined;
        const discard = () => {
          if (download && returned !== undefined) {
            const uri = returned;
            returned = undefined;
            void native.releaseAppFile?.(uri).catch(() => {});
          }
        };
        void pending.then(
          (raw) => {
            returned = raw;
            if (settled && !delivered) discard();
          },
          () => {},
        );
        try {
          const raw = await Promise.race([stopped, pending]);
          if (engines.get(key) !== engine || lifetime.aborted) throw stale();
          if (signal.aborted) throw Error("cancelled");
          delivered = true;
          return raw;
        } catch {
          if (engines.get(key) !== engine || lifetime.aborted) throw stale();
          throw Error(signal.aborted ? "cancelled" : "network");
        } finally {
          settled = true;
          if (!delivered) discard();
          signal.removeEventListener("abort", cancel);
          lifetime.removeEventListener("abort", changed);
        }
      };
    },
    speechFactory(target: Target) {
      const key = scope(target),
        engine = engines.get(key);
      if (
        !engine ||
        !native.openSpeech ||
        !native.writeSpeech ||
        !native.closeSpeech
      )
        return undefined;
      return () => {
        if (engines.get(key) !== engine) throw Error("语音识别会话已失效");
        engine.stop?.();
        const id = engine.id,
          stream = String(++sequence);
        let active = true,
          queued = 0,
          committed = false;
        let tail = Promise.resolve();
        const socket: SpeechSocket = {
          binaryType: "arraybuffer",
          onmessage: null,
          onclose: null,
          onerror: null,
          get readyState() {
            return active ? 1 : 3;
          },
          get bufferedAmount() {
            return queued;
          },
          close() {
            if (!active) return;
            active = false;
            subscription.remove();
            if (engine.stop === fail) engine.stop = undefined;
            void native.closeSpeech!(id, stream).catch(() => {});
          },
          send(data) {
            if (!active || committed) throw Error("语音识别会话已关闭");
            if (data === '{"type":"commit"}') committed = true;
            else if (
              !(data instanceof ArrayBuffer) ||
              !data.byteLength ||
              data.byteLength % 2 ||
              data.byteLength > 65536
            )
              throw Error("语音数据格式错误");
            const pcm =
              data instanceof ArrayBuffer
                ? new Uint8Array(data)
                : new Uint8Array(0);
            queued += pcm.byteLength;
            tail = tail
              .then(async () => {
                if (active) await native.writeSpeech!(id, stream, pcm);
                queued -= pcm.byteLength;
              })
              .catch(fail);
          },
        };
        function fail() {
          if (!active) return;
          socket.close();
          socket.onclose?.call(socket as WebSocket, {} as CloseEvent);
        }
        const subscription = native.addListener("onSpeech", (event) => {
          if (!active || event.id !== id || event.stream !== stream) return;
          if (!event.frame) {
            fail();
            return;
          }
          socket.onmessage?.call(
            socket as WebSocket,
            { data: event.frame } as MessageEvent,
          );
        });
        engine.stop = fail;
        tail = native.openSpeech!(id, stream).catch(fail);
        return socket;
      };
    },
    async accountKey({ serverId, serverUrl, userId }: Target) {
      try {
        return await native.accountKey(serverId, serverUrl, userId);
      } catch {
        throw Error("sdk_account_key_failed");
      }
    },
    listAccounts: () => native.listAccounts(),
    canOpenOffline: async (key: string) =>
      !unconfirmed && (await native.canOpenOffline?.(key)) === true,
    loadAccount: (key: string) => native.loadAccount(key),
    saveAccount: (key: string, metadata: string) =>
      native.saveAccount(key, metadata),
    removeAccount: (key: string, forget: boolean) =>
      native.removeAccount(key, forget),
    logoutSaved:
      native.logoutSaved &&
      (async (key: string, lastUsedAt: number) => {
        if (unconfirmed) throw Error("sdk_close_unconfirmed");
        return native.logoutSaved!(key, lastUsedAt);
      }),
    openEngine(
      target: Target,
      session: string | null,
      emit: (frame: string) => void,
    ) {
      if (unconfirmed) throw Error("sdk_close_unconfirmed");
      // 以实例而非账号分流，防止同账号重开时收到旧回调。
      const id = String(++sequence);
      const key = scope(target);
      const instance: Instance = { id, lifetime: new AbortController() };
      engines.set(key, instance);
      function detach() {
        if (engines.get(key) === instance) engines.delete(key);
        instance.lifetime.abort();
        instance.stop?.();
      }
      let closing: Promise<void> | undefined;
      let finished = false;
      let failed = false;
      let resolveClose!: () => void;
      let releaseFailed = false;
      const closed = new Promise<void>((resolve) => {
        resolveClose = resolve;
      });
      const subscription = native.addListener("onFrame", (event) => {
        if (event.id !== id || finished) return;
        const ack =
          event.frame.length < 64 &&
          /^\s*\{\s*"t"\s*:\s*"closed"\s*\}\s*$/.test(event.frame);
        if (ack || !failed) emit(event.frame);
        if (ack) finish();
      });
      function finish() {
        if (finished) return;
        finished = true;
        detach();
        subscription.remove();
        Promise.resolve()
          .then(() => native.release(id))
          .then(resolveClose, () => {
            releaseFailed = true;
            resolveClose();
          });
      }
      function fail() {
        if (finished || failed) return;
        failed = true;
        detach();
        emit('{"t":"fatal","error":"mobile_failure"}');
      }
      const { serverId, serverUrl, userId } = target;
      let tail = native
        .openEngine(id, serverId, serverUrl, userId, session)
        .catch(() => {
          fail();
          finish();
        });
      function close() {
        if (closing) return closing;
        detach();
        let timer: ReturnType<typeof setTimeout>;
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(Error("sdk_close_unconfirmed")),
            30_000,
          );
        });
        // 投递失败仍要走原生关闭路径；超时不等同于已释放账号锁。
        const stop = tail.then(async () => {
          if (!finished) await native.close(id);
          await closed;
          if (releaseFailed) throw Error("sdk_release_failed");
        });
        closing = Promise.race([stop, timeout])
          .catch(() => {
            unconfirmed = true;
            finish();
            throw Error("sdk_close_unconfirmed");
          })
          .finally(() => clearTimeout(timer));
        return closing;
      }
      return {
        post(frame: string) {
          if (closing || finished || failed) return;
          tail = tail
            .then(() =>
              finished || failed ? undefined : native.post(id, frame),
            )
            .catch(() => {
              fail();
              void close().catch(() => {});
            });
        },
        close,
      };
    },
  };
}
