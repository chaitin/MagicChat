import { participantID, participantMatches } from "@/domain/rtc/participant";
import {
  requireOptionalNativeModule,
  type EventSubscription,
} from "expo-modules-core";
import { AppState, Platform } from "react-native";
import {
  incomingRTCInvitations,
  type RTCController,
  type RTCSession,
  type RTCState,
} from "@/adapters/sdk/meetings";

export type CallAction = {
  scope: string;
  id: string;
  action: string;
  eventId: string;
  grantId?: string;
  routeToken?: string;
  callUUID?: string;
  expiresAt?: string;
};
type SystemModule = {
  syncAsync(
    scope: string,
    id: string,
    name: string,
    phase: string,
    video: boolean,
    expires: number,
    callUUID: string,
  ): Promise<boolean>;
  endCallAsync?(uuid: string): Promise<void>;
  clearAsync(scope: string): Promise<void>;
  getPendingActionAsync(): Promise<CallAction | null>;
  consumeActionAsync(id: string): Promise<void>;
  addListener(
    name: "onCallAction",
    handler: (action: CallAction) => void,
  ): EventSubscription;
};
const native = requireOptionalNativeModule<SystemModule>("MagicChatRTCSystem");

/** Native events carry the immutable authenticated target scope. A native
 * answer is a user intent; the business API still arbitrates accept/join. */
export function attachRTCSystem(
  controller: RTCController,
  scope: string,
  resolvePush?: (event: CallAction) => Promise<string | null>,
) {
  if (!native) return () => {};
  let stopped = false;
  let current: string | undefined;
  let currentCallUUID: string | undefined;
  let signature = "";
  let nativeRevision = 0;
  let endRevision = 0;
  let queue = Promise.resolve();
  const handled = new Set<string>();
  const expired = (event: CallAction) =>
    (Boolean(event.grantId && event.routeToken) ||
      event.expiresAt !== undefined) &&
    (!Number.isFinite(Number(event.expiresAt)) ||
      Number(event.expiresAt) <= controller.serverNow());
  const consume = async (event: CallAction) => {
    handled.add(event.eventId);
    if (!stopped) await native.consumeActionAsync(event.eventId);
  };
  const expire = async (event: CallAction) => {
    if (!expired(event)) return false;
    if (event.callUUID) await native.endCallAsync?.(event.callUUID);
    await consume(event);
    return true;
  };
  const apply = (event: CallAction) => {
    const pushed = !!(event.grantId && event.routeToken);
    const revision = endRevision;
    const superseded = async () => {
      if (stopped) return true;
      if (event.action !== "end" && revision !== endRevision) {
        await consume(event);
        return true;
      }
      return false;
    };
    const execute = async () => {
      if (await superseded()) return;
      // Retry a failed native acknowledgement without running business or
      // media actions again.
      if (handled.has(event.eventId)) {
        await consume(event);
        return;
      }
      if (await expire(event)) return;
      if (await superseded()) return;
      if (event.action !== "end" && controller.getSnapshot().busy) return;
      if (event.grantId && event.routeToken) {
        const id = await resolvePush?.(event);
        if (await superseded()) return;
        if (await expire(event)) return;
        if (!id) {
          if (event.callUUID) await native.endCallAsync?.(event.callUUID);
          await consume(event);
          return;
        }
        event = {
          ...event,
          scope,
          id,
          grantId: undefined,
          routeToken: undefined,
        };
      }
      if (event.scope !== scope) {
        await consume(event);
        return;
      }
      if (["answer", "mute", "unmute"].includes(event.action)) {
        const latest = await native.getPendingActionAsync();
        if (await superseded()) return;
        if (latest && latest.eventId !== event.eventId) {
          await consume(event);
          return;
        }
        if (await expire(event)) return;
      }
      if (await superseded()) return;
      const state = controller.getSnapshot();
      if (event.action !== "end" && state.busy) return;
      const session =
        state.sessions.find((s) => s.id === event.id) ??
        (state.selected?.id === event.id ? state.selected : null);
      if (!session) {
        if (!state.enabled) return;
        await controller.refresh();
        if (await superseded()) return;
        const fresh = controller.getSnapshot();
        if (
          fresh.sessions.some((s) => s.id === event.id) ||
          fresh.selected?.id === event.id
        )
          apply(event);
        else await consume(event);
        return;
      }
      if (session.status === "ended") {
        if (pushed && event.callUUID)
          await native.endCallAsync?.(event.callUUID);
        await consume(event);
        return;
      }
      const owned = ownsSystemCall(controller, state, session);
      if (Platform.OS === "ios" && session.kind === "meeting") {
        // Older servers can still send PushKit invites. Release the mandatory
        // system report, but honor an answer/reject made before route resolution.
        if (pushed && event.callUUID)
          await native.endCallAsync?.(event.callUUID);
        if (
          !pushed ||
          owned ||
          !event.callUUID ||
          !["answer", "end"].includes(event.action)
        ) {
          await consume(event);
          return;
        }
        if (await superseded()) return;
      }
      const expectedUUID =
        owned && current === session.id && currentCallUUID
          ? currentCallUUID
          : systemCallUUID(
              session,
              !owned && session.allowed_actions.includes("accept"),
              controller.serverNow(),
            );
      if (event.callUUID && event.callUUID !== expectedUUID) {
        await consume(event);
        return;
      }
      if (
        event.action === "incoming" &&
        !owned &&
        session.device_ring_enabled === false
      ) {
        await native.endCallAsync?.(event.callUUID ?? expectedUUID);
        await consume(event);
        return;
      }
      if (handled.has(event.eventId)) {
        await consume(event);
        return;
      }
      handled.add(event.eventId);
      if (
        event.action === "answer" &&
        session.allowed_actions.includes("accept")
      ) {
        const outcome = await controller.accept(session);
        if (await superseded()) return;
        if (outcome === "failed")
          await native.endCallAsync?.(event.callUUID ?? expectedUUID);
      }
      if (event.action === "end") {
        if (owned || session.allowed_actions.includes("reject")) {
          endRevision++;
          queue = Promise.resolve();
          if (owned) await controller.leave(session.kind === "call");
          else await controller.reject(session);
        }
      }
      if (
        state.selected?.id === session.id &&
        session.status !== "ended" &&
        session.connection?.connection_phase === "connected" &&
        ((event.action === "mute" && state.microphone) ||
          (event.action === "unmute" && !state.microphone))
      )
        await controller.toggleMicrophone();
      await consume(event);
    };
    // Native hangup must reach the controller's preemptive leave even while
    // a queued answer or microphone action is awaiting a platform callback.
    if (event.action === "end") void execute().catch(() => undefined);
    else queue = queue.then(execute).catch(() => undefined);
  };
  const sync = () => {
    const state = controller.getSnapshot();
    void native
      .getPendingActionAsync()
      .then((event) => {
        if (event && !stopped && (!state.busy || event.action === "end"))
          apply(event);
      })
      .catch(() => undefined);
    const selected = state.selected;
    const connected =
      selected && ownsSystemCall(controller, state, selected) ? selected : null;
    const incoming = incomingRTCInvitations(
      state.sessions,
      controller.serverNow(),
      state.incomingIds,
    ).find((invitation) => Platform.OS !== "ios" || invitation.kind === "call");
    // Keep an owned meeting in the app, including while joining/recovering.
    // Android still needs its foreground service for every active session.
    const session =
      Platform.OS === "ios" && connected?.kind === "meeting"
        ? null
        : (connected ?? incoming);
    if (!session) {
      if (current) {
        const ending = current;
        const uuid = currentCallUUID ?? current;
        const stamp = `${ending}:${uuid}:ended`;
        if (signature === stamp) return;
        signature = stamp;
        const revision = ++nativeRevision;
        void native
          .syncAsync(
            scope,
            ending,
            "即应通话",
            "ended",
            false,
            Date.now(),
            uuid,
          )
          .then((applied) => {
            if (nativeRevision !== revision) return;
            signature = "";
            if (applied) {
              current = undefined;
              currentCallUUID = undefined;
            }
          })
          .catch(() => {
            if (nativeRevision === revision) signature = "";
          });
      }
      return;
    }
    const ringing =
      !connected &&
      session === incoming &&
      session.allowed_actions.includes("accept");
    const phase = ringing
      ? "ringing"
      : session.connection?.connection_phase === "connected"
        ? "connected"
        : "connecting";
    const callUUID =
      !ringing && current === session.id && currentCallUUID
        ? currentCallUUID
        : systemCallUUID(session, ringing, controller.serverNow());
    const stamp = `${session.id}:${callUUID}:${phase}:${state.camera}`;
    if (stamp === signature) return;
    signature = stamp;
    const revision = ++nativeRevision;
    current = session.id;
    currentCallUUID = callUUID;
    // Android camera foreground capability follows actual camera acquisition.
    const name = callerName(session, controller.userId);
    const expires = controller.localDeadline(
      ringing
        ? session.invitations.find((i) => i.id === callUUID)?.expires_at
        : (session.connection?.phase_deadline ?? session.deadline),
    );
    void native
      .syncAsync(
        scope,
        session.id,
        name,
        phase,
        Platform.OS === "ios" ? session.media_mode === "video" : state.camera,
        expires ?? Date.now() + 30000,
        callUUID,
      )
      .then((applied) => {
        if (!applied && nativeRevision === revision) signature = "";
      })
      .catch(() => {
        if (nativeRevision === revision) signature = "";
      });
  };
  const unsubscribe = controller.subscribe(sync);
  const events = native.addListener("onCallAction", apply);
  const appState = AppState.addEventListener("change", (state) => {
    if (state === "active") {
      signature = "";
      sync();
      void native
        .getPendingActionAsync()
        .then((event) => {
          if (event && !stopped) apply(event);
        })
        .catch(() => undefined);
    }
  });
  void native
    .getPendingActionAsync()
    .then((event) => {
      if (event && !stopped) apply(event);
    })
    .catch(() => undefined);
  sync();
  return () => {
    stopped = true;
    unsubscribe();
    events.remove();
    appState.remove();
    void native.clearAsync(scope).catch(() => undefined);
  };
}
function ownsSystemCall(
  controller: RTCController,
  state: RTCState,
  session: RTCSession,
) {
  return (
    state.selected?.id === session.id &&
    session.status !== "ended" &&
    (state.mediaActive || state.recovering || controller.isJoining(session.id))
  );
}
function systemCallUUID(session: RTCSession, ringing: boolean, now: number) {
  const invitations = session.invitations.filter((invitation) =>
    ringing
      ? invitation.status === "pending" &&
        Date.parse(invitation.expires_at) > now
      : invitation.status === "accepted",
  );
  invitations.sort(
    (a, b) => Date.parse(b.expires_at) - Date.parse(a.expires_at),
  );
  return (
    (!ringing && session.connection?.id) || invitations[0]?.id || session.id
  );
}
function callerName(session: RTCSession, user: string) {
  const creator =
    session.members.find((member) =>
      participantMatches(member, session.created_by),
    ) ??
    session.participants.find((participant) =>
      participantMatches(participant, session.created_by),
    );
  const createdByMe =
    session.created_by === user ||
    (!!creator && participantMatches(creator, user));
  const other =
    session.participants.find(
      (participant) =>
        !participantMatches(participant, user) &&
        !participantMatches(participant, session.created_by),
    ) ?? session.members.find((member) => !participantMatches(member, user));
  const id =
    session.kind === "call" && createdByMe
      ? other && participantID(other)
      : session.created_by;

  return (
    session.members.find((m) => participantMatches(m, id ?? ""))?.name ??
    (session.kind === "call" ? "语音通话" : "会议邀请")
  );
}
