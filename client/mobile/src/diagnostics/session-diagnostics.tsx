import { useState } from "react"
import { Modal } from "react-native"
import { useRouter } from "expo-router"
import { AppHeader } from "@/components/navigation/app-header"
import { KeyboardAwareScreen } from "@/components/layout/keyboard-aware-screen"
import { Text } from "@/components/mi-sans-text"
import { XGUIButton, useXGUITheme } from "@/xgui"
import type { SDKSession } from "@/adapters/sdk/contracts"
import { useConnectionLabel, useSessionCounts, type AccountControls } from "@/providers/sdk-workspace"

type Props = { sdk: AccountControls; session: SDKSession }
export function Diagnostics({ sdk, session, onClose }: Props & { onClose: () => void }) {
  const router = useRouter()
  const { colors } = useXGUITheme()
  const { client, account } = session
  const counts = useSessionCounts(session)
  const connection = useConnectionLabel()
  const [summary, setSummary] = useState("")
  function check(label: string, action: () => Promise<string>) {
    return (
      <XGUIButton
        disabled={sdk.busy}
        variant="secondary"
        onPress={() => {
          setSummary("")
          void sdk.runCheck(async (signal) => {
            const value = await action()
            if (!signal.aborted && sdk.isCurrent(session)) setSummary(value)
          })
        }}
      >
        {label}
      </XGUIButton>
    )
  }
  const offline = !client.state.current().online
  return (
    <Modal visible onRequestClose={onClose}>
      <AppHeader title="SDK 诊断" onBackPress={onClose} />
      <KeyboardAwareScreen
        edges={["bottom"]}
        contentBackground={colors.background0}
        contentStyle={{ gap: 14, padding: 18 }}
      >
        <Text accessibilityLiveRegion="polite" style={{ color: colors.textSecondary }}>
          {connection} · {sdk.busy ? "执行中…" : sdk.status || summary || "仅展示本次连接的检查结果"}
        </Text>
        <Text style={{ color: colors.textSecondary }}>
          连接就绪 {counts.ready} 次 · 离线 {counts.offline} 次 · 校准 {counts.synced} 次
        </Text>
        <Text style={{ color: colors.textSecondary }}>
          上报前台 {counts.foreground} 次 · 后台 {counts.background} 次
        </Text>
        <Text style={{ color: colors.textSecondary }}>
          消息变更 {counts.changes} 次 · 实时提醒 {counts.incoming} 次
        </Text>
        <XGUIButton
          variant="secondary"
          disabled={sdk.busy}
          onPress={() => {
            onClose()
            router.push("/server-management?mode=manage")
          }}
        >
          服务器管理
        </XGUIButton>
        {sdk.localOnly ? (
          <Text style={{ color: colors.textSecondary }}>网络恢复后将自动复核当前账号身份。</Text>
        ) : (
          check(offline ? "恢复联网" : "模拟离线", async () => {
            await sdk.setDiagnosticOnline(offline)
            if (offline) return "已请求联网"
            try {
              await client.account.getMe()
              return "离线请求未被拒绝"
            } catch (error) {
              if ((error as { code?: string })?.code === "offline") return "离线请求已拒绝"
              throw error
            }
          })
        )}
        {!offline && !sdk.localOnly
          ? check("主动重连", async () => {
              await client.reconnect()
              return "已请求重连"
            })
          : null}
        {check("校验本人身份", async () =>
          (await client.account.getMe()).id === account.userId ? "身份一致" : "身份不一致",
        )}
        {check("同步并查询会话", async () => {
          const { failed } = await client.sync()
          const rows = await client.conversations.list({ limit: 30 })
          return "首批会话 " + rows.length + " 条，校准失败 " + failed.length + " 项"
        })}
        {check("刷新通讯录摘要", async () => {
          const r = await client.contacts.refresh()
          return "用户 " + r.userCount + "，群组 " + r.groupCount
        })}
        {check("查询首个会话的最近消息", async () => {
          const [first] = await client.conversations.list({ limit: 1 })
          if (!first) return "暂无会话"
          const page = await client.messages.list({ conversationId: first.id, limit: 20 })
          return "读取到 " + page.messages.length + " 条消息（不展示正文）"
        })}
        <XGUIButton disabled={sdk.busy} onPress={() => void sdk.closeSession()}>
          关闭并保留登录
        </XGUIButton>
      </KeyboardAwareScreen>
    </Modal>
  )
}
