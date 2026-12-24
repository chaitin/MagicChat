import { useCallback, useEffect, useRef, useState } from "react"
import { Alert, BackHandler, Pressable, StyleSheet, View } from "react-native"
import { useFocusEffect, useRouter, type Href } from "expo-router"
import { Text } from "@/components/mi-sans-text"
import type { ServerConfig } from "@/core/server-model"
import { LoginView } from "@/features/auth/login-view"
import { useServers } from "@/providers/server-provider"
import { XGUISwitch, useXGUITheme, useXGUIToast } from "@/xgui"
import type { CodeSender, SDKSession } from "@/adapters/sdk/contracts"
import { recentLoginEmail } from "@/application/session/login-assistance"
import { SDKAccountList } from "./sdk-account-list"
import { confirmAccountExit } from "./confirm-account-exit"
import { configuredAccounts } from "@/application/session/accounts"
import { accountItems } from "./sdk-account-items"
import { SDKLoginForm } from "@/features/auth/sdk-login-form"
import { sdkServerTarget } from "@/adapters/sdk/target"
import type { AccountControls } from "@/providers/sdk-workspace"

function useAccountBack(busy: boolean, fallback: Href) {
  const router = useRouter()
  const back = useCallback(() => {
    if (busy) return
    if (router.canGoBack()) router.back()
    else router.replace(fallback)
  }, [router, busy, fallback])
  useFocusEffect(
    useCallback(() => {
      const listener = BackHandler.addEventListener("hardwareBackPress", () => {
        if (!busy) return false
        return true
      })
      return () => listener.remove()
    }, [busy]),
  )
  return back
}

type Info = Awaited<ReturnType<CodeSender["getInfo"]>>

export function SDKLoginScreen({
  sdk,
  adding = false,
  retryLogin = false,
}: {
  sdk: AccountControls
  adding?: boolean
  retryLogin?: boolean
}) {
  const { selectedServer: server } = useServers()
  const { directory: manager, busy } = sdk
  const router = useRouter()
  const { colors } = useXGUITheme()
  const [attempt, retry] = useState(0)
  const [info, setInfo] = useState<Info | null>()
  const [retryAt, setRetryAt] = useState(0)
  const [more, setMore] = useState(false)
  const toast = useXGUIToast()
  const [remember, setRemember] = useState(sdk.product && !sdk.session)
  const auth = useRef<CodeSender | null>(null)
  const [recent, setRecent] = useState("")
  const hint =
    (!adding || retryLogin) && sdk.reauth?.serverId === server.id && sdk.reauth.url === server.url
      ? sdk.reauth
      : undefined
  const suggest = !adding && !sdk.session && !sdk.reauth
  useFocusEffect(
    useCallback(() => {
      if (!manager || !suggest) return
      let live = true
      void recentLoginEmail(manager, server).then(
        (email) => {
          if (live) setRecent(email)
        },
        () => {
          if (live) setRecent("")
        },
      )
      return () => {
        live = false
        setRecent("")
      }
    }, [manager, server, suggest]),
  )
  const back = useAccountBack(busy, sdk.session ? "/messages" : "/server-management")
  useEffect(() => {
    if (!manager) return
    const controller = new AbortController()
    const timeout = setTimeout(() => {
      controller.abort()
      setInfo(null)
    }, 8000)
    async function load() {
      const service = manager!.createAuth(sdkServerTarget(server))
      auth.current = service
      const result = await service.getInfo(controller.signal)
      if (!controller.signal.aborted) setInfo(result)
    }
    void load()
      .catch(() => {
        if (!controller.signal.aborted) setInfo(null)
      })
      .finally(() => clearTimeout(timeout))
    return () => {
      clearTimeout(timeout)
      controller.abort()
      auth.current = null
    }
  }, [manager, server, attempt])
  function requestCode(email: string) {
    const service = auth.current
    if (!service || !info?.emailCodeLoginEnabled || Date.now() < retryAt) return
    void sdk.runCheck(async (signal) => {
      try {
        const result = await service.requestEmailCode(email, signal)
        if (!signal.aborted && auth.current === service) {
          setRetryAt(Date.now() + result.retryAfterSeconds * 1000)
          toast.show({ type: "success", message: "验证码已发送，请查收邮箱。", modal: false })
        }
      } catch (error) {
        const seconds = (error as { retryAfterSeconds?: number })?.retryAfterSeconds
        if (seconds && auth.current === service) setRetryAt(Date.now() + seconds * 1000)
        throw error
      }
    })
  }

  function link(label: string, onPress: () => void) {
    return (
      <Pressable
        accessibilityRole="button"
        disabled={busy}
        onPress={onPress}
        style={({ pressed }) => [styles.link, { opacity: pressed || busy ? 0.5 : 1 }]}
      >
        <Text style={{ color: colors.link, fontSize: 14 }}>{label}</Text>
      </Pressable>
    )
  }
  return (
    <LoginView appInfo={info ?? undefined} busy={busy} onBack={back}>
      <View style={styles.form}>
        {!manager ? (
          <Text style={{ color: colors.destructive }}>账号服务未就绪，请确认应用版本后重试。</Text>
        ) : (
          <SDKLoginForm
            initialEmail={hint?.email ?? (suggest ? recent : "")}
            methods={info ?? { emailCodeLoginEnabled: true, passwordLoginEnabled: true }}
            busy={busy || info === undefined}
            connectionFailed={info === null}
            onRetryConnection={() => {
              setInfo(undefined)
              retry((n) => n + 1)
            }}
            retryAt={retryAt}
            onRequestCode={requestCode}
            onSubmit={(credentials) => {
              void sdk.activate(server, { type: "login", credentials }, remember)
            }}
          />
        )}
        {sdk.status ? (
          <Text
            accessibilityLiveRegion="polite"
            style={{ color: sdk.status ? colors.destructive : colors.textSecondary }}
          >
            {sdk.status}
          </Text>
        ) : null}
        {!sdk.session && manager && (more || sdk.product) ? (
          <>
            <View style={styles.restore}>
              <Text style={{ flex: 1, color: colors.textSecondary }}>下次启动自动恢复</Text>
              <XGUISwitch
                accessibilityLabel="下次启动自动恢复"
                disabled={busy}
                value={remember}
                onValueChange={(value) => {
                  if (!value) return setRemember(false)
                  Alert.alert(
                    "下次启动自动恢复？",
                    "仅对本页接下来成功登录或恢复的账号生效。启动时会自动联网，可能继续发送已受理的待发消息。",
                    [
                      { text: "取消", style: "cancel" },
                      { text: "允许恢复", onPress: () => setRemember(true) },
                    ],
                  )
                }}
              />
            </View>
          </>
        ) : null}
        <View style={styles.links}>
          {!sdk.session && manager
            ? link("恢复最近账号", () => void sdk.activate(server, { type: "recent" }, remember))
            : null}
          {!sdk.session && manager ? link(more ? "收起选项" : "更多选项", () => setMore(!more)) : null}
          {more && !sdk.session && manager
            ? link("切换账号", () => router.push("/account-management"))
            : null}
          {more || sdk.session || !manager
            ? link("选择服务器", () =>
                router.replace(sdk.session ? "/server-management?mode=add-account" : "/server-management"),
              )
            : null}
        </View>
        <Text numberOfLines={1} style={[styles.caption, { color: colors.textSecondary }]}>
          {sdk.product ? server.name : server.name + " · 仅限测试账号"}
        </Text>
      </View>
    </LoginView>
  )
}

const styles = StyleSheet.create({
  form: { gap: 12 },
  restore: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 8, minHeight: 44 },
  links: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "center",
    columnGap: 12,
  },
  link: { minHeight: 44, paddingHorizontal: 6, justifyContent: "center" },
  caption: { fontSize: 13, lineHeight: 20, textAlign: "center" },
})

export function SDKAccountsScreen({ sdk }: { sdk: AccountControls }) {
  const { servers } = useServers()
  const { directory: manager, busy, session } = sdk
  const router = useRouter()
  const back = useAccountBack(busy, session ? "/me" : "/login")
  const [rows, setRows] = useState<Awaited<ReturnType<typeof configuredAccounts<ServerConfig>>>>([])
  const [failed, setFailed] = useState(false)
  const [retryAccount, setRetryAccount] = useState<SDKSession["account"] | null>(null)
  useFocusEffect(
    useCallback(() => {
      if (!manager || busy) return
      let live = true
      void configuredAccounts(manager, servers).then(
        (result) => {
          if (live) {
            setRows(result)
            setFailed(false)
          }
        },
        () => {
          if (live) {
            setRows([])
            setFailed(true)
          }
        },
      )
      return () => {
        live = false
      }
    }, [manager, servers, busy]),
  )
  function find(key: string) {
    return rows.find((row) => row.account.key === key)?.server
  }
  const accounts = accountItems(
    rows.map((row) => row.account),
    session?.account.key,
  )
  const items = accounts.map((item) => {
    const name = find(item.accountId)?.name
    const same = accounts.filter((other) => other.email === item.email)
    const ambiguous = same.some(
      (other) => other.accountId !== item.accountId && find(other.accountId)?.name === name,
    )
    const label =
      same.length > 1
        ? item.email + " · " + name + (ambiguous ? " · " + item.accountId.slice(-6) : "")
        : item.email
    return {
      ...item,
      email: label,
      accessibilityLabel: name + "，" + item.accessibilityLabel,
    }
  })
  return (
    <SDKAccountList
      inline
      items={items}
      busy={busy}
      onBack={back}
      error={failed || !manager ? "无法读取本机账号。" : sdk.status}
      onAdd={() => router.push("/server-management?mode=add-account")}
      onSwitch={async (key) => {
        const selected = rows.find((row) => row.account.key === key)
        if (!selected || busy) return
        setRetryAccount(null)
        const ok = await sdk.activate(selected.server, { type: "switch", key })
        if (!ok) setRetryAccount(selected.account)
      }}
      onRetryLogin={
        retryAccount && sdk.status && !busy
          ? () => {
              if (!sdk.prepareReauth(retryAccount)) return Alert.alert("原服务器已变化，请重新选择服务器。")
              setRetryAccount(null)
              router.push({ pathname: "/login", params: { mode: "add-account", reauth: "1" } })
            }
          : undefined
      }
      onRequestLogout={(key) => {
        setRetryAccount(null)
        const row = rows.find(({ account }) => account.key === key)
        if (row && !busy) void sdk.signOut(row.account, confirmAccountExit)
      }}
    />
  )
}
