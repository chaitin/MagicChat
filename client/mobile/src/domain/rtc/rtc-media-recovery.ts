import type { RTCJoinResult } from "../../../../shared/meeting-protocol";

export type RTCMediaEvent = "reconnecting" | "reconnected";

/** Use SDK reasonName/status fields; messages may be localized or contain URLs. */
export function rtcMediaFailure(error: unknown): Error & { code: string } {
  const value =
    error && typeof error === "object"
      ? (error as {
          reasonName?: string;
          status?: number;
          context?: { status?: number };
        })
      : {};
  const status = value.status ?? value.context?.status;
  const code =
    value.reasonName === "Cancelled"
      ? "media_cancelled"
      : value.reasonName === "NotAllowed" ||
          value.reasonName === "ServiceNotFound" ||
          value.reasonName === "LeaveRequest" ||
          [401, 403, 404].includes(status ?? 0)
        ? "media_resync"
        : "media_retry";
  return Object.assign(
    new Error(
      code === "media_cancelled" ? "通话连接已取消" : "通话连接中断，正在恢复",
    ),
    { code },
  );
}

// Leave enough of the fixed 30s recovery window for business-controlled cleanup
// and replacement. A Room's own signaling retries never create a new budget.
export const rtcSDKReconnectPolicy = {
  nextRetryDelayInMs(context: {
    retryCount: number;
    elapsedMs: number;
    retryReason?: Error;
  }): number | null {
    if (
      context.retryReason &&
      rtcMediaFailure(context.retryReason).code !== "media_retry"
    )
      return null;
    if (context.elapsedMs >= 8000 || context.retryCount >= 5) return null;
    return Math.min(
      500 * 2 ** context.retryCount,
      2000,
      8000 - context.elapsedMs,
    );
  },
};

export function rtcSDKConnectOptions(result: RTCJoinResult) {
  const remaining = Math.max(
    1,
    Math.min(
      20000,
      Date.parse(result.expires_at) - Date.parse(result.snapshot.server_time),
    ),
  );
  return {
    autoSubscribe: false,
    maxRetries: 0,
    websocketTimeout: Math.min(10000, remaining),
    peerConnectionTimeout: remaining,
  };
}
