import { useCallback, useEffect, useState } from "react"
import { BrowserCallAudio } from "../../../../../integrations/hosts/browser-audio"
import type {
  RTCCoreState,
  RTCJoinResult,
} from "../../../../../integrations/typescript/meeting-media"
import { Button } from "@/components/ui/button"

export function usePrivateCall(targetId: string) {
  const [state, setState] = useState<{ targetId: string; value: RTCCoreState } | null>(null)
  const [problem, setProblem] = useState<{ targetId: string; message: string } | null>(null)
  const error = problem?.targetId === targetId ? problem.message : ""
  const command = useCallback(
    async (name: string, body?: Record<string, unknown>) => {
      const result = await window.desktop!.accountData.rtc({
        targetId,
        deviceId: "private-call",
        path: "/rtc/call/" + name,
        method: "POST",
        body,
      })
      if (!result.ok) throw new Error(result.error.message)
      return result.data
    },
    [targetId],
  )
  useEffect(() => {
    let closed = false
    const lease = crypto.randomUUID()
    const media = new BrowserCallAudio()
    const stop = window.desktop?.accountData.onChanged((event) => {
      if (event.targetId !== targetId || (event.callLease && event.callLease !== lease)) return
      if (!closed && event.callState) setState({ targetId, value: event.callState })
    })
    const stopMedia = window.desktop?.accountData.onCallMedia((event) => {
      if (event.targetId !== targetId || event.callLease !== lease) return
      const { id, op } = event
      const args = event.args as
        | { enabled?: boolean; video?: boolean; result?: RTCJoinResult; feedbackId?: string }
        | undefined
      const execute = async () => {
        switch (op) {
          case "permissions":
            return media.requestPermissions(args?.video === true)
          case "connect": {
            if (!args?.result) throw new Error("invalid_media")
            const notify = (event: string) => {
              if (!closed)
                void command("media-event", { id: args.feedbackId, event }).catch(() => {})
            }
            return media.connect(args.result, () => notify("disconnected"), notify)
          }
          case "disconnect":
            return media.disconnect()
          case "microphone":
            return media.microphone(args?.enabled === true)
          default:
            throw new Error("unsupported_media_effect")
        }
      }
      void execute()
        .then(
          () => command("media-result", { id }),
          () => command("media-result", { id, error: true }),
        )
        .catch(() => {})
    })
    void command("start", { lease })
      .then((value) => {
        if (!closed && value) setState({ targetId, value: value as RTCCoreState })
      })
      .catch(() => {})
    return () => {
      closed = true
      void media
        .disconnect()
        .catch(() => {})
        .then(() => command("stop", { lease }))
        .catch(() => {})
        .finally(() => {
          stop?.()
          stopMedia?.()
        })
    }
  }, [targetId, command])
  const value = state?.targetId === targetId ? state.value : null
  const run = (name: string, body?: Record<string, unknown>) => {
    setProblem(null)
    void command(name, body).catch((reason) => setProblem({ targetId, message: reason.message }))
  }
  const incoming =
    !value?.mediaActive && !value?.recovering && !value?.joining
      ? value?.sessions.find(
          (session) => session.kind === "call" && value.incomingIds?.includes(session.id),
        )
      : undefined
  const selected = value?.selected?.kind === "call" ? value.selected : null
  const session = incoming ?? selected
  const [minimized, setMinimized] = useState(false)
  const active = !!value?.mediaActive
  const elsewhere =
    !!session?.lease?.connection_id &&
    session.connection?.id !== session.lease.connection_id &&
    !incoming
  const view = session ? (
    <section
      role="dialog"
      aria-label="语音通话"
      className="fixed right-6 bottom-6 z-50 grid w-80 gap-3 rounded-xl border bg-card p-5 text-card-foreground shadow-xl"
    >
      <strong>语音通话</strong>
      <span>{(session.members ?? []).map((member) => member.name).join("、")}</span>
      {!minimized && (
        <>
          <p role="status">
            {session.status === "ended"
              ? "通话已结束"
              : incoming
                ? "语音来电"
                : elsewhere
                  ? "通话在其他设备进行中"
                  : value?.recovering
                    ? "正在重新连接…"
                    : active
                      ? "通话中"
                      : value?.joining
                        ? "正在连接…"
                        : session.status === "active"
                          ? "通话未连接"
                          : "正在呼叫…"}
          </p>
          {(error || value?.error) && <p role="alert">{error || value?.error}</p>}
          <div className="flex flex-wrap gap-2">
            {incoming ? (
              <>
                <Button
                  disabled={value?.busy}
                  onClick={() => run("accept", { sessionId: session.id })}
                >
                  接听
                </Button>
                <Button
                  variant="destructive"
                  disabled={value?.busy}
                  onClick={() => run("reject", { sessionId: session.id })}
                >
                  拒绝
                </Button>
              </>
            ) : session.status !== "ended" ? (
              <>
                {elsewhere && (
                  <Button disabled={value?.busy} onClick={() => run("takeover")}>
                    接管通话
                  </Button>
                )}
                {!active &&
                  !elsewhere &&
                  session.status === "active" &&
                  session.allowed_actions.includes("join") && (
                    <Button
                      disabled={value?.busy || value?.joining || value?.recovering}
                      onClick={() => run("join", { sessionId: session.id })}
                    >
                      加入通话
                    </Button>
                  )}
                {active && (
                  <Button
                    variant="outline"
                    aria-pressed={value?.microphone}
                    disabled={value?.busy}
                    onClick={() => run("microphone")}
                  >
                    {value?.microphone ? "静音" : "开启麦克风"}
                  </Button>
                )}
                <Button
                  variant="destructive"
                  disabled={value?.leaving}
                  onClick={() => run("leave")}
                >
                  挂断
                </Button>
              </>
            ) : (
              <Button onClick={() => run("close")}>关闭</Button>
            )}
          </div>
        </>
      )}
      <Button size="sm" variant="ghost" onClick={() => setMinimized(!minimized)}>
        {minimized ? "返回通话" : "最小化"}
      </Button>
    </section>
  ) : error || value?.error ? (
    <p role="alert">{error || value?.error}</p>
  ) : null
  return {
    enabled:
      value?.enabled === true &&
      (value.creationEnabled ||
        value.sessions.some((item) => item.kind === "call" && item.status !== "ended")),
    startCall: (conversationId: string) => {
      setMinimized(false)
      const existing = value?.sessions.find(
        (item) =>
          item.kind === "call" &&
          item.status !== "ended" &&
          (item.conversation_id === conversationId ||
            item.conversation_ids?.includes(conversationId)),
      )
      run(existing ? "open" : "begin", existing ? { sessionId: existing.id } : { conversationId })
    },
    view,
  }
}
