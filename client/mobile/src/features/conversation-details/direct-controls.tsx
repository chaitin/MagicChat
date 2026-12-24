import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { Alert, BackHandler, Modal } from "react-native"
import { useIsFocused } from "expo-router"
import type { ClientConversationMember } from "@/core/models"
import { ConversationReportForm } from "@/features/conversation-report/conversation-report-form"
import { XGUIDialog, XGUIList, XGUIListItem, XGUISwitch, useXGUIToast } from "@/xgui"
import { XGUIOverlayHost, type XGUIOverlayHostHandle } from "@/xgui/components/xgui-overlay-host"
import type { AccountScope } from "@/adapters/sdk/contracts"
import { sdkAvatarServer } from "@/adapters/sdk/target"
import { directActions, type DirectAPI, type ReportInput } from "./direct-actions"

export function DirectControls({
  reportBack,
  onReport,
  session,
  conversationId,
  peer,
}: {
  session: AccountScope<DirectAPI>
  conversationId: string
  peer: ClientConversationMember
  reportBack?: () => void
  onReport?: () => void
}) {
  const toast = useXGUIToast()
  const focused = useIsFocused()
  const { client, account } = session
  const [blocked, setBlocked] = useState<boolean | null>()
  const [confirm, setConfirm] = useState<boolean | null>(null)
  const [report, setReport] = useState(false)
  const [pending, setPending] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const back = useRef<() => boolean>(null)
  const overlay = useRef<XGUIOverlayHostHandle>(null)
  const busy = useRef(false)
  const current = useRef<ReturnType<typeof directActions> | null>(null)
  useLayoutEffect(() => {
    const cancel = new AbortController()
    const api = directActions(client, account.userId, conversationId, peer.id, cancel.signal)
    current.current = api
    if (!reportBack)
      void api.block().then(
        (value) => {
          if (!cancel.signal.aborted) setBlocked(value)
        },
        () => {
          if (!cancel.signal.aborted) setBlocked(null)
        },
      )
    return () => {
      current.current = null
      cancel.abort()
    }
  }, [client, account.userId, conversationId, peer.id, attempt, reportBack])
  useEffect(() => {
    if (!reportBack || !focused) return
    const listener = BackHandler.addEventListener("hardwareBackPress", () => {
      if (!overlay.current?.requestClose()) back.current?.()
      return true
    })
    return () => listener.remove()
  }, [reportBack, focused])
  async function change(value: boolean) {
    const api = current.current
    if (!api || busy.current || typeof blocked !== "boolean" || value === blocked) return
    busy.current = true
    setPending(true)
    setConfirm(null)
    try {
      const updated = await api.block(value)
      if (current.current === api) setBlocked(updated)
    } catch {
      if (current.current === api) {
        setBlocked(null)
        Alert.alert("黑名单状态未确认", "请重新查询状态，避免重复操作。")
      }
    } finally {
      busy.current = false
      if (current.current === api) setPending(false)
    }
  }
  async function submit(input: ReportInput) {
    const api = current.current
    if (!api || busy.current) throw Error("unavailable")
    busy.current = true
    setPending(true)
    try {
      await api.report(input)
    } finally {
      busy.current = false
      if (current.current === api) setPending(false)
    }
  }
  const closeReport = reportBack ?? (() => setReport(false))
  const form =
    report || reportBack ? (
      <XGUIOverlayHost ref={overlay}>
        <ConversationReportForm
          backRef={back}
          conversationId={conversationId}
          session={sdkAvatarServer(account)}
          target={peer}
          onBack={closeReport}
          createReportMutation={{ isPending: pending, mutateAsync: submit }}
          onResult={(success, error) => {
            if (!current.current) return
            if (success) {
              closeReport()
              toast.show({
                message: "举报已提交，我们将在 24 小时内处理",
                type: "text",
                modal: false,
                duration: 1500,
              })
            } else
              Alert.alert(
                "未能确认举报结果",
                (error as { code?: string })?.code === "offline"
                  ? "当前离线，请联网后重试。"
                  : "请先核对会话和提交状态，不要重复提交。",
              )
          }}
        />
      </XGUIOverlayHost>
    ) : null
  if (reportBack) return form
  return (
    <>
      <XGUIList size="large">
        {blocked === null ? (
          <XGUIListItem
            title="重新查询黑名单"
            onPress={() => {
              setBlocked(undefined)
              setAttempt((n) => n + 1)
            }}
          />
        ) : (
          <XGUIListItem
            title="黑名单"
            value={blocked === undefined ? "查询中" : undefined}
            trailing={
              <XGUISwitch
                accessibilityLabel="黑名单"
                value={!!blocked}
                disabled={pending || blocked === undefined}
                onValueChange={setConfirm}
              />
            }
          />
        )}
        <XGUIListItem
          separator
          title="举报"
          disabled={pending}
          onPress={onReport ?? (() => setReport(true))}
        />
      </XGUIList>
      {confirm !== null ? (
        <XGUIDialog
          open
          dismissible
          title={confirm ? "加入黑名单？" : "解除黑名单？"}
          description={
            confirm
              ? "对方将无法再向你发送私聊消息，你仍可向对方发送消息。"
              : "解除后，对方可以再次向你发送私聊消息。"
          }
          onOpenChange={(open) => {
            if (!open) setConfirm(null)
          }}
          actions={[
            { label: "取消", onPress: () => setConfirm(null) },
            {
              label: confirm ? "加入黑名单" : "确认解除",
              variant: confirm ? "destructive" : "primary",
              disabled: pending,
              onPress: () => void change(confirm),
            },
          ]}
        />
      ) : null}
      {report ? (
        <Modal
          visible
          onRequestClose={() => {
            if (!overlay.current?.requestClose()) back.current?.()
          }}
        >
          {form}
        </Modal>
      ) : null}
    </>
  )
}
