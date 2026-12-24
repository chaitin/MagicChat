import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { Alert, BackHandler, Modal } from "react-native"
import { useIsFocused, useNavigation } from "expo-router"
import { LivePage } from "@/navigation/session-page"
import { uuid } from "expo-modules-core"
import { ContentState } from "@/components/feedback/content-state"
import { AppHeader } from "@/components/navigation/app-header"
import { KeyboardAwareScreen } from "@/components/layout/keyboard-aware-screen"
import type { ClientConversation } from "@/core/models"
import type { SendTargetRequest } from "@/navigation/send-target"
import { SendToView } from "@/features/send-to/send-to-view"
import { needsVerification } from "@/application/session/accounts"
import { useXGUIToast, XGUIDialog } from "@/xgui"
import type { AccountScope, SDKClient } from "@/adapters/sdk/contracts"
import { sdkAvatarServer } from "@/adapters/sdk/target"
import { sdkConversationCard } from "@/features/messages/sdk-conversation-model"
import { createForwardBatch, type ForwardMode } from "./forward-batch"

type Batch = ReturnType<typeof createForwardBatch>

export type PickerClient = Pick<SDKClient, "subscribe"> & {
  conversations: Pick<SDKClient["conversations"], "watch">
  messages: Pick<SDKClient["messages"], "send" | "forward">
}

type PickerProps = {
  routed?: boolean
  session: AccountScope<PickerClient>
  request:
    | Extract<SendTargetRequest, { purpose: "namecard" }>
    | { purpose: "forward"; sourceConversationId: string; messageIds: string[]; mode: ForwardMode }
  onClose: (submitted?: boolean) => void
}

export function SDKSendPicker(props: PickerProps) {
  if (!props.routed) return <Picker {...props} />
  return (
    <LivePage kind="send-to" onDismiss={props.onClose}>
      <Picker {...props} />
    </LivePage>
  )
}

function Picker({ session, request, onClose, routed }: PickerProps) {
  const toast = useXGUIToast()
  const focused = useIsFocused()
  const navigation = useNavigation()
  const { client, account } = session
  const [server] = useState(() => sdkAvatarServer(account))
  const [choices, setChoices] = useState<ClientConversation[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [sending, setSending] = useState(false)
  const [retry, setRetry] = useState<Batch | null>(null)
  const busy = useRef(false)
  const live = useRef(false)
  useEffect(() => {
    if (!routed || !focused) return
    navigation.setOptions({ gestureEnabled: !sending && !retry })
    const sub = BackHandler.addEventListener("hardwareBackPress", () => busy.current || !!retry)
    return () => sub.remove()
  }, [navigation, routed, sending, retry, focused])
  useLayoutEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [client])
  useEffect(() => {
    // 授权变化时自动撤下失效目标，不能沿用打开选择页时的权限快照。
    return client.conversations.watch(
      {},
      (rows) => {
        const byId = new Map(rows.map((row) => [row.id, row]))
        setChoices(
          rows
            .filter(
              (row) =>
                !row.hidden &&
                row.canSend === true &&
                !row.archived &&
                (row.type !== "topic" ||
                  (row.participating &&
                    !!row.parentId &&
                    byId.get(row.parentId)?.canSend === true &&
                    !byId.get(row.parentId)?.hidden)),
            )
            .map((row) => sdkConversationCard(row, row.parentId ? byId.get(row.parentId) : undefined)),
        )
        setFailed(false)
      },
      () => setFailed(true),
    )
  }, [client])

  function close() {
    if (!busy.current && live.current) onClose()
  }
  async function submit(ids: string[], batch?: Batch) {
    if (!live.current || !focused || busy.current || !choices || failed) return
    if (needsVerification(client)) return Alert.alert("当前仅能查看本地记录，请联网复核身份后再发送。")
    if (
      !ids.length ||
      ids.length > 20 ||
      (request.purpose === "namecard" && ids.length !== 1) ||
      ids.some((id) => !choices.some((c) => c.id === id))
    ) {
      Alert.alert("无法发送", "请重新选择仍可发送的会话。")
      return
    }
    busy.current = true
    setSending(true)
    setRetry(null)
    try {
      if (request.purpose === "namecard") {
        const { type, id } = request.entity
        try {
          await client.messages.send({
            conversationId: ids[0],
            body: { type: "entity_card", entity_type: type, entity_id: id },
          })
          if (live.current) {
            onClose()
            toast.show({ message: "名片已加入发送队列", modal: false, type: "text", duration: 1000 })
          }
        } catch (reason) {
          if (!live.current) return
          if ((reason as { outcome?: string })?.outcome === "unknown") {
            onClose()
            Alert.alert("名片受理结果未确认", "请先核对目标会话，避免重复提交。")
          } else Alert.alert("名片未受理", "请检查目标会话的发送权限。")
        }
        return
      }
      const job =
        batch ??
        createForwardBatch(
          client.messages,
          request.sourceConversationId,
          request.messageIds,
          ids,
          uuid.v4(),
          request.mode,
        )
      try {
        await job.submit()
      } catch {
        // 响应丢失不代表未发送。只允许以相同操作标识手动重试。
        if (live.current) setRetry(job)
        return
      }
      if (!live.current) return
      const status = job.status()
      if (status.remaining.length) setRetry(job)
      else {
        onClose(true)
        toast.show({
          message:
            "已转发到 " +
            status.sent +
            " 个会话" +
            (status.pendingSync ? "，本机同步尚未完成，无需重发。" : ""),
          modal: false,
          type: "text",
          duration: status.pendingSync ? 2500 : 1000,
        })
      }
    } catch {
      if (live.current) Alert.alert("无法准备转发，请返回后重新选择。")
    } finally {
      busy.current = false
      if (live.current) setSending(false)
    }
  }
  const status = retry?.status()
  const canRetry = !!status && !failed && status.remaining.every((id) => choices?.some((c) => c.id === id))
  const view = (
    <>
      {choices && !failed ? (
        <SendToView
          session={server}
          conversations={choices}
          request={request}
          title={
            request.purpose === "forward" && request.messageIds.length > 1
              ? (request.mode === "merged" ? "合并转发" : "逐条转发") +
                "（" +
                request.messageIds.length +
                "）"
              : undefined
          }
          onBack={close}
          submitting={sending}
          send={submit}
        />
      ) : (
        <KeyboardAwareScreen scrollable={false} edges={["bottom"]}>
          <AppHeader title={request.purpose === "namecard" ? "发送名片" : "转发消息"} onBackPress={close} />
          <ContentState loading={!failed} message={failed ? "加载会话失败，请返回重试。" : "正在加载会话"} />
        </KeyboardAwareScreen>
      )}
      {status && retry ? (
        <XGUIDialog
          open
          title="转发结果"
          description={
            "已确认发送到 " +
            status.sent +
            " 个会话，另有 " +
            status.remaining.length +
            " 个失败或结果未确认。" +
            (canRetry ? "只重试未确认目标，不重复发送已成功的消息。" : "目标会话状态已变，请返回核对。")
          }
          actions={[
            {
              label: "结束",
              onPress: () => {
                if (live.current && !busy.current) onClose(true)
              },
            },
            ...(canRetry
              ? [
                  {
                    label: "重试剩余目标",
                    variant: "primary" as const,
                    onPress: () => void submit(status.remaining, retry),
                  },
                ]
              : []),
          ]}
        />
      ) : null}
    </>
  )
  return routed ? (
    view
  ) : (
    <Modal visible onRequestClose={close}>
      {view}
    </Modal>
  )
}
