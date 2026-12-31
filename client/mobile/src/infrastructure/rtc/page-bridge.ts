import { allowedMeetingPageRequest } from "./page-request-policy.ts";
import {
  incomingRTCInvitations,
  type RTCController,
  type RTCTransport,
} from "@/adapters/sdk/meetings";

const idPattern = /^[a-f0-9-]{36}$/i;

export function createMeetingPageBridge(options: {
  channel: string;
  origin: string;
  controller: RTCController;
  request: RTCTransport;
  send: (value: unknown) => void;
  copy: (text: string) => Promise<void>;
  speaker: (enabled: boolean) => Promise<void>;
  resumeAudio: () => Promise<void>;
  supportsScreenShare?: () => boolean;
  onReady?: () => void;
  onMenuOpen?: (open: boolean) => void;
  onControlsHeight?: (height: number) => void;
}) {
  const { controller } = options;
  let disposed = false;
  let documentGeneration = 0;
  let lastSerial = 0;
  let lastState = "";
  let scheduled = false;
  const publish = (force = false) => {
    if (disposed) return;
    const state = controller.getSnapshot();
    const owns =
      state.mediaActive ||
      state.recovering ||
      (!!state.selected && controller.isJoining(state.selected.id)) ||
      (!!state.selected?.connection &&
        state.selected.status !== "ended" &&
        state.selected.connection.connection_phase !== "left");
    const incoming = incomingRTCInvitations(
      state.sessions,
      controller.serverNow(),
      state.incomingIds,
    )[0];
    const selected = !owns && incoming ? incoming : state.selected;
    const message = {
      v: 1,
      channel: options.channel,
      kind: "state",
      state: { ...state, selected },
      userId: controller.userId,
      microphoneRequest: controller.microphoneRequest(),
      capabilities: { screenShare: options.supportsScreenShare?.() === true },
    };
    const encoded = JSON.stringify(message);
    if (!force && encoded === lastState) return;
    lastState = encoded;
    options.send(message);
  };
  const subscription = controller.subscribe(() => {
    if (scheduled || disposed) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      publish();
    });
  });
  const selected = () => {
    const state = controller.getSnapshot();
    const owned =
      state.mediaActive ||
      state.recovering ||
      (!!state.selected && controller.isJoining(state.selected.id)) ||
      (!!state.selected?.connection &&
        state.selected.status !== "ended" &&
        state.selected.connection.connection_phase !== "left");
    const session = !owned
      ? (incomingRTCInvitations(
          state.sessions,
          controller.serverNow(),
          state.incomingIds,
        )[0] ?? state.selected)
      : state.selected;
    if (!session) throw new Error("没有选中的会议");
    return session;
  };
  const receive = async (raw: string, sourceURL: string) => {
    if (disposed || raw.length > 65536) return;
    let source: URL;
    try {
      source = new URL(sourceURL);
    } catch {
      return;
    }
    if (source.origin !== options.origin || source.pathname !== "/embed/native")
      return;
    let message: Record<string, any>;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (!message || typeof message !== "object" || Array.isArray(message))
      return;
    if (
      message.v !== 1 ||
      message.channel !== options.channel ||
      typeof message.id !== "string" ||
      message.id.length > 100
    )
      return;
    const serial = Number(message.id);
    if (!Number.isSafeInteger(serial) || serial <= lastSerial) return;
    lastSerial = serial;
    const generation = documentGeneration;
    const respond = (value?: unknown, error?: string) => {
      if (!disposed && generation === documentGeneration)
        options.send({
          v: 1,
          channel: options.channel,
          kind: "result",
          id: message.id,
          value,
          error,
        });
    };
    try {
      const args = Array.isArray(message.args) ? message.args : [];
      let result: unknown;
      switch (message.name) {
        case "layout":
          if (
            typeof args[0] !== "number" ||
            !Number.isFinite(args[0]) ||
            args[0] < 80 ||
            args[0] > 600
          )
            throw new Error("无效会议布局");
          options.onControlsHeight?.(Math.ceil(args[0]));
          break;
        case "menu":
          if (typeof args[0] !== "boolean") throw new Error("无效菜单状态");
          options.onMenuOpen?.(args[0]);
          break;
        case "ready":
          options.onReady?.();
          publish(true);
          break;
        case "join":
          result = await controller.join(selected());
          break;
        case "joinContext":
          if (typeof args[0] !== "string" || !idPattern.test(args[0])) throw new Error("无效会议加入凭据");
          result = await controller.joinContext(args[0]);
          break;
        case "accept":
          result = await controller.accept(selected());
          break;
        case "reject":
          result = await controller.reject(selected());
          break;
        case "leave":
          result = await controller.leave(args[0] === true);
          break;
        case "takeover":
          result = await controller.takeover();
          break;
        case "toggleMicrophone":
          result = await controller.toggleMicrophone();
          break;
        case "toggleCamera":
          result = await controller.toggleCamera();
          break;
        case "toggleScreen":
          if (!options.supportsScreenShare?.())
            throw new Error("当前客户端暂不支持发起屏幕共享");
          result = await controller.toggleScreen();
          break;
        case "resumeAudio":
          result = await options.resumeAudio();
          break;
        case "refresh":
          result = await controller.refresh();
          break;
        case "begin": {
          const [targets, mode] = args;
          if (
            !Array.isArray(targets) ||
            targets.length > 100 ||
            !["audio", "video"].includes(mode) ||
            targets.some(
              (target) =>
                !target ||
                !["user", "group"].includes(target.type) ||
                !idPattern.test(target.id) ||
                !idPattern.test(target.conversation_id),
            )
          )
            throw new Error("无效会议邀请");
          result = await controller.beginResolved(
            async () => ({ targets }),
            mode,
          );
          break;
        }
        case "openRecord":
          if (!idPattern.test(args[0])) throw new Error("无效会议");
          result = await controller.openRecord(args[0]);
          break;
        case "close":
          controller.close();
          break;
        case "update":
          if (
            !args[0] ||
            typeof args[0] !== "object" ||
            Array.isArray(args[0]) ||
            (args[1] !== undefined && !idPattern.test(args[1]))
          )
            throw new Error("无效会议操作");
          result = await controller.update(args[0], args[1]);
          break;
        case "requestMicrophone":
          if (!idPattern.test(args[0])) throw new Error("无效参会者");
          result = await controller.requestMicrophone(args[0]);
          break;
        case "respondMicrophoneRequest":
          if (!idPattern.test(args[0]) || typeof args[1] !== "boolean")
            throw new Error("无效开麦请求");
          result = await controller.respondMicrophoneRequest(args[0], args[1]);
          break;
        case "copy":
          if (typeof args[0] !== "string" || args[0].length > 8192)
            throw new Error("无效复制内容");
          result = await options.copy(args[0]);
          break;
        case "speaker":
          if (typeof args[0] !== "boolean") throw new Error("无效音频输出");
          result = await options.speaker(args[0]);
          break;
        case "request": {
          const method = args[1] ?? "GET";
          if (!allowedMeetingPageRequest(args[0], method))
            throw new Error("会议页面请求不受支持");
          const own = controller.getSnapshot().selected?.id;
          const meeting = /^\/api\/v1\/meetings\/([^/]+)\//.exec(args[0])?.[1];
          if (meeting && meeting !== own)
            throw new Error("会议页面不能操作其他会议");
          result = await options.request(args[0], method, args[2], args[3]);
          if (args[0] === "/api/v1/preferences" && method === "PATCH") {
            await controller.loadPreferences();
            await controller.refresh();
          }
          break;
        }
        default:
          throw new Error("会议页面操作不受支持");
      }
      respond(result);
      publish();
    } catch (error) {
      respond(
        undefined,
        error instanceof Error ? error.message : "会议操作失败",
      );
    }
  };
  return {
    receive,
    publish: () => publish(true),
    // A WebView document reload restarts the page's command IDs. Only the
    // native navigation event may reset this boundary, never a page command.
    beginDocument() {
      if (disposed) return;
      documentGeneration++;
      lastSerial = 0;
      lastState = "";
    },
    close() {
      disposed = true;
      subscription();
    },
  };
}
