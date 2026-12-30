import { DesktopRTC } from "@/features/rtc/desktop-rtc"
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { HugeiconsIcon } from "@/components/icons/hugeicons-icon"
import {
  ArrowLeftRightIcon,
  Loading03Icon,
  RefreshIcon,
  WifiDisconnected01Icon,
} from "@hugeicons/core-free-icons"
import { useAnimatedToast } from "@/components/motion/animated-toast-provider"
import { Button as BeButton } from "@/components/motion/button/base"
import { ShaderBackground } from "@/components/motion/shader-background"
import { FieldGroup } from "@/components/ui/field"
import { LoginForm, LoginFrame } from "@/components/login-form"
import { PoweredBy } from "@/components/powered-by"
import { SettingsDialog } from "@/components/settings-dialog"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { ServerSelectPage } from "./server-select-page"
import { SdkAccountPicker } from "./sdk-account-picker"
import { SdkReadPage } from "../chat/sdk-read-page"
import { SigningInPage } from "./signing-in-page"
import { ChatPage } from "../chat/chat-page"
import { useConnection } from "./use-connection"
import type { ThemePreference } from "../../../shared/desktop"
import type { AccountDataSyncEvent } from "../../../shared/account-data"
import { isAuthenticationFailure } from "../../../shared/auth"

// 两种 Electron 构建共用 SDK 工作区；无 Electron 的样式预览仍使用浏览器示例页。
declare const __SDK_RENDERER__: boolean
const sdkOnly = typeof __SDK_RENDERER__ !== "undefined" && __SDK_RENDERER__

export function LoginPage({
  theme,
  resolvedTheme,
  onThemeChange,
  onOrganizationNameChange,
}: {
  theme: ThemePreference
  resolvedTheme: Exclude<ThemePreference, "system">
  onThemeChange: (theme: ThemePreference) => void
  onOrganizationNameChange: (name: string) => void
}) {
  const { showToast } = useAnimatedToast()
  const accounts = window.desktop?.auth?.accounts
  const {
    catalog,
    connection,
    error,
    loading,
    isPreview,
    accept,
    acceptUser,
    acceptCatalog,
    reloadCatalog,
    connect,
    clearError,
    retry,
  } = useConnection()
  const [screen, setScreen] = useState<"startup" | "servers" | "login" | "signing-in" | "chat">(
    "startup",
  )
  const [recovery, setRecovery] = useState<AccountDataSyncEvent | null>(null)
  const shownConnectionError = useRef("")
  const [busy, setBusy] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [quitOpen, setQuitOpen] = useState(false)
  const [quitPending, setQuitPending] = useState(false)
  const [sessionNoticeOpen, setSessionNoticeOpen] = useState(false)
  const [refreshingAll, setRefreshingAll] = useState(false)
  const [supportsWebGL] = useState(() => {
    try {
      const context = document.createElement("canvas").getContext("webgl2")
      context?.getExtension("WEBGL_lose_context")?.loseContext()
      return Boolean(context)
    } catch {
      return false
    }
  })
  const [notificationTarget, setNotificationTarget] = useState<{
    targetId: string
    conversationId: string
    messageId: string
  } | null>(null)
  const enterChat = useCallback(() => {
    setRefreshingAll(false)
    setScreen("chat")
  }, [])
  const handleInitializationFailure = useCallback(
    (problem: { code: string; message: string }) => {
      setRefreshingAll(false)
      if (refreshingAll && connection?.user && !isAuthenticationFailure(problem.code)) {
        setScreen("chat")
        showToast({ status: "error", title: "刷新失败", description: problem.message })
        return
      }
      if (connection) accept({ ...connection, user: null })
      setScreen("servers")
      showToast({ status: "error", title: "账号初始化失败", description: problem.message })
    },
    [accept, connection, refreshingAll, showToast],
  )
  const handleSignOut = useCallback(async () => {
    if (!connection || !window.desktop) return false
    try {
      const result = await window.desktop.auth.signOut(connection.targetId)
      if (!result.ok) {
        showToast({ status: "error", title: "退出登录失败", description: result.error.message })
        return false
      }
      accept({ ...connection, user: null })
      setScreen(accounts ? "servers" : "login")
      return true
    } catch {
      showToast({ status: "error", title: "退出登录失败", description: "请稍后重试" })
      return false
    }
  }, [accept, accounts, connection, showToast])

  const leaveRecovery = useCallback(async () => {
    if (!connection || !window.desktop) return
    const result = await window.desktop.accountData.leaveRealtime(connection.targetId)
    if (!result.ok) {
      showToast({ status: "error", title: "返回登录失败", description: result.error.message })
      return
    }
    accept({ ...connection, user: null })
    setRecovery(null)
    setScreen(accounts ? "servers" : "login")
  }, [connection, accounts, accept, showToast])

  useEffect(
    () =>
      accounts?.onEnded((event) => {
        if (!connection || event.targetId !== connection.targetId) return
        accept({ ...connection, user: null })
        setScreen("servers")
        showToast({ status: "error", title: event.message })
      }),
    [accounts, connection, accept, showToast],
  )

  useEffect(() => {
    if (sdkOnly || accounts || screen !== "chat" || !connection?.targetId || !window.desktop) return
    const targetId = connection.targetId
    const bridge = window.desktop.accountData
    let cancelled = false
    let revision = -1
    setRecovery(null)
    const receive = (event: AccountDataSyncEvent) => {
      if (cancelled || event.targetId !== targetId || (event.revision ?? 0) < revision) return
      revision = event.revision ?? 0
      setRecovery(event.state === "ready" ? null : event)
      if (event.state === "failed" && event.error && isAuthenticationFailure(event.error.code)) {
        void leaveRecovery()
        showToast({ status: "error", title: "登录已失效", description: event.error.message })
      }
    }
    const unsubscribe = bridge.onSyncStateChange(receive)
    void bridge.getSyncState(targetId).then((result) => {
      if (result.ok) receive(result.data)
    })
    const retry = () => {
      void bridge.retryRealtime(targetId)
    }
    window.addEventListener("online", retry)
    window.addEventListener("focus", retry)
    return () => {
      cancelled = true
      unsubscribe()
      window.removeEventListener("online", retry)
      window.removeEventListener("focus", retry)
    }
  }, [accounts, screen, connection, accept, showToast, leaveRecovery])

  useEffect(() => window.desktop?.onOpenSettings(() => setSettingsOpen(true)), [])
  useEffect(() => window.desktop?.onRequestQuit(() => setQuitOpen(true)), [])
  useEffect(
    () =>
      window.desktop?.sdkDesktop
        ? undefined
        : window.desktop?.onOpenMessageNotification((event) => setNotificationTarget(event)),
    [],
  )

  useEffect(() => {
    onOrganizationNameChange(connection?.user ? connection.info.organizationName : "")
  }, [connection?.info.organizationName, connection?.user, onOrganizationNameChange])

  useEffect(() => {
    if (screen !== "startup" || loading) return
    setScreen(connection?.user ? "signing-in" : "servers")
  }, [connection?.user, loading, screen])

  useEffect(() => {
    if (screen !== "login" || !error || shownConnectionError.current === error.message) return
    shownConnectionError.current = error.message
    showToast({ status: "error", title: "无法连接服务器", description: error.message })
  }, [error, screen, showToast])

  async function confirmQuit() {
    if (quitPending || !window.desktop) return
    setQuitPending(true)
    try {
      await window.desktop.windowControls.quit()
    } catch {
      setQuitPending(false)
      showToast({ status: "error", title: "无法关闭即应，请稍后重试" })
    }
  }

  const quitConfirmDialog = (
    <AlertDialog
      open={quitOpen}
      onOpenChange={(open) => {
        if (!quitPending) setQuitOpen(open)
      }}
    >
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>确认关闭即应</AlertDialogTitle>
          <AlertDialogDescription>即应将停止运行，确认要关闭吗？</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={quitPending}>取消</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={quitPending}
            onClick={(event) => {
              event.preventDefault()
              void confirmQuit()
            }}
          >
            {quitPending ? (
              <HugeiconsIcon icon={Loading03Icon} className="animate-spin" aria-hidden />
            ) : null}
            关闭即应
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )

  const traySettingsDialog = (
    <SettingsDialog
      theme={theme}
      catalog={catalog}
      disabled={busy || loading || isPreview || !catalog.servers.length}
      onThemeChange={onThemeChange}
      onCatalogChange={acceptCatalog}
      open={settingsOpen}
      onOpenChange={setSettingsOpen}
      trigger={null}
    />
  )

  if (screen === "startup") {
    return (
      <>
        <AuthBackground theme={resolvedTheme} supportsWebGL={supportsWebGL}>
          <SigningInPage loadingOnly />
        </AuthBackground>
        {traySettingsDialog}
        {quitConfirmDialog}
      </>
    )
  }

  if (screen === "chat" && accounts && connection) {
    const reader = window.desktop?.reader
    if (!reader) return <p role="alert">聊天服务不可用，请检查桌面 SDK 发行物。</p>
    return (
      <>
        <SdkReadPage
          key={connection.targetId}
          bridge={reader}
          connection={connection}
          rail={{
            catalog,
            theme,
            resolvedTheme,
            onThemeChange,
            onCatalogChange: acceptCatalog,
            onUserUpdated: acceptUser,
            onSignOut: handleSignOut,
            onRequestQuit: () => setQuitOpen(true),
          }}
        >
          <SdkAccountPicker
            key={connection.targetId}
            bridge={accounts}
            current={connection}
            onSelected={(next) => {
              accept(next)
              setScreen("signing-in")
            }}
          />
          <div className="flex justify-between gap-2">
            <BeButton variant="outline" onClick={() => void leaveRecovery()}>
              添加账号
            </BeButton>
            <BeButton variant="secondary" onClick={() => void handleSignOut()}>
              退出登录
            </BeButton>
          </div>
        </SdkReadPage>
        {traySettingsDialog}
        {quitConfirmDialog}
      </>
    )
  }
  if (sdkOnly && screen === "chat") return <p role="alert">SDK 登录状态不可用，请重新打开应用。</p>
  if (!sdkOnly && screen === "chat") {
    return (
      <>
        <DesktopRTC targetId={connection?.targetId ?? ""} userId={connection?.user?.id ?? ""}>
          <div
            inert={Boolean(recovery)}
            aria-hidden={recovery ? true : undefined}
            className="contents"
          >
            <ChatPage
              documentsEnabled={connection?.info.documentsEnabled === true}
              targetId={connection?.targetId ?? ""}
              serverUrl={connection?.server.url ?? ""}
              userId={connection?.user?.id ?? ""}
              userName={connection?.user?.nickname?.trim() || connection?.user?.name || "我"}
              onUserUpdated={acceptUser}
              userEmail={connection?.user?.email ?? ""}
              organizationName={connection?.info.organizationName ?? "通讯录"}
              resolvedTheme={resolvedTheme}
              theme={theme}
              catalog={catalog}
              isPreview={isPreview}
              onThemeChange={onThemeChange}
              onSignOut={handleSignOut}
              onRequestQuit={() => setQuitOpen(true)}
              onCatalogChange={acceptCatalog}
              onRefresh={() => {
                setRefreshingAll(true)
                setScreen("signing-in")
              }}
              notificationTarget={
                notificationTarget?.targetId === connection?.targetId ? notificationTarget : null
              }
              onNotificationHandled={() => setNotificationTarget(null)}
            />
          </div>
          {recovery && (
            <div
              className="fixed inset-0 z-50"
              role="dialog"
              aria-modal="true"
              aria-label="恢复连接"
            >
              <AuthBackground theme={resolvedTheme} supportsWebGL={supportsWebGL}>
                <SigningInPage
                  loadingOnly
                  label={
                    recovery.state === "failed"
                      ? "连接失败"
                      : recovery.phase === "synchronizing"
                        ? "正在同步聊天数据"
                        : "正在重新连接"
                  }
                >
                  {recovery.phase === "waiting" && (
                    <p className="text-sm text-muted-foreground">
                      第 {recovery.attempt} 次重连，稍后自动重试
                    </p>
                  )}
                  {recovery.error && (
                    <p className="text-sm text-muted-foreground">{recovery.error.message}</p>
                  )}
                  <div className="flex gap-3">
                    {recovery.state !== "failed" && (
                      <BeButton
                        variant="secondary"
                        onClick={() =>
                          void window.desktop?.accountData.retryRealtime(connection!.targetId)
                        }
                      >
                        立即重试
                      </BeButton>
                    )}
                    <BeButton variant="secondary" onClick={() => void leaveRecovery()}>
                      返回登录
                    </BeButton>
                  </div>
                </SigningInPage>
              </AuthBackground>
            </div>
          )}
          {traySettingsDialog}
        </DesktopRTC>
        {quitConfirmDialog}
        <AlertDialog open={sessionNoticeOpen} onOpenChange={setSessionNoticeOpen}>
          <AlertDialogContent size="sm">
            <AlertDialogHeader>
              <AlertDialogTitle>登录状态仅在本次运行有效</AlertDialogTitle>
              <AlertDialogDescription>
                无法安全保存登录状态。请安装或解锁系统密钥环（Linux 可使用 Secret Service 或
                KWallet），然后重新登录。 当前会话不会写入不受保护的文件，退出应用后需要重新登录。
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogAction>知道了</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </>
    )
  }

  if (screen === "servers") {
    return (
      <>
        <AuthBackground theme={resolvedTheme} supportsWebGL={supportsWebGL}>
          <ServerSelectPage
            savedAccounts={
              accounts && (
                <SdkAccountPicker
                  bridge={accounts}
                  onSelected={(next) => {
                    accept(next)
                    setScreen("signing-in")
                  }}
                />
              )
            }
            catalog={catalog}
            loading={loading}
            isPreview={isPreview}
            initialError={error?.message}
            theme={theme}
            onThemeChange={onThemeChange}
            onCatalogChange={acceptCatalog}
            onReloadCatalog={reloadCatalog}
            onSelect={async (serverId) => {
              const result = await connect(serverId)
              if (result.ok) setScreen(result.data.user ? "signing-in" : "login")
              return result
            }}
          />
        </AuthBackground>
        {traySettingsDialog}
        {quitConfirmDialog}
      </>
    )
  }

  if (screen === "signing-in") {
    return (
      <>
        <AuthBackground theme={resolvedTheme} supportsWebGL={supportsWebGL}>
          <SigningInPage
            targetId={connection?.targetId ?? ""}
            refreshAll={refreshingAll}
            onComplete={enterChat}
            onFailure={handleInitializationFailure}
          />
        </AuthBackground>
        {traySettingsDialog}
        {quitConfirmDialog}
      </>
    )
  }

  return (
    <>
      <AuthBackground theme={resolvedTheme} supportsWebGL={supportsWebGL}>
        <main className="login-page login-page--shader">
          <div className="auth-surface auth-surface--shader grid min-h-full grid-rows-[1fr_auto] gap-4 p-6 text-foreground md:p-10">
            <div className="flex items-center justify-center">
              <div className="flex w-full max-w-sm flex-col gap-3">
                <div className="flex h-8 items-center justify-between gap-2 text-sm text-muted-foreground">
                  <div className="flex items-center gap-2">
                    <BeButton
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="gap-2 rounded-md px-2.5 text-sm text-muted-foreground hover:text-foreground"
                      disabled={busy}
                      onClick={() => {
                        clearError()
                        setScreen("servers")
                      }}
                    >
                      <HugeiconsIcon icon={ArrowLeftRightIcon} className="size-4" aria-hidden />
                      切换服务器
                    </BeButton>
                  </div>
                  <SettingsDialog
                    theme={theme}
                    catalog={catalog}
                    disabled={busy || isPreview}
                    onThemeChange={onThemeChange}
                    onCatalogChange={acceptCatalog}
                  />
                </div>
                {!loading && !error && connection ? (
                  <LoginForm
                    key={connection.targetId}
                    connection={connection}
                    isPreview={isPreview}
                    onBusyChange={setBusy}
                    onSignedIn={({ user, savedLogin, targetId }) => {
                      accept({
                        ...connection,
                        targetId: targetId ?? connection.targetId,
                        user,
                        savedLogin: accounts ? undefined : (savedLogin ?? connection.savedLogin),
                      })
                      setScreen("signing-in")
                    }}
                  />
                ) : (
                  <LoginFrame heading={`登录到 ${connection?.info.organizationName ?? "服务器"}`}>
                    <section aria-label="账号登录">
                      <FieldGroup>
                        {loading ? (
                          <div
                            role="status"
                            className="flex min-h-64 flex-col items-center justify-center gap-3 text-center"
                          >
                            <HugeiconsIcon
                              icon={Loading03Icon}
                              className="size-6 animate-spin text-muted-foreground"
                              aria-hidden
                            />
                            <h2 className="font-medium">正在连接服务器</h2>
                          </div>
                        ) : error ? (
                          <div
                            role="alert"
                            className="flex min-h-64 flex-col items-center justify-center gap-3 text-center"
                          >
                            <HugeiconsIcon
                              icon={WifiDisconnected01Icon}
                              className="size-6 text-muted-foreground"
                              aria-hidden
                            />
                            <BeButton type="button" variant="outline" onClick={() => void retry()}>
                              <HugeiconsIcon icon={RefreshIcon} aria-hidden />
                              重新连接
                            </BeButton>
                          </div>
                        ) : null}
                      </FieldGroup>
                    </section>
                  </LoginFrame>
                )}
              </div>
            </div>
            <PoweredBy />
          </div>
        </main>
      </AuthBackground>
      {traySettingsDialog}
      {quitConfirmDialog}
    </>
  )
}

function AuthBackground({
  children,
  theme,
  supportsWebGL,
}: {
  children: ReactNode
  theme: Exclude<ThemePreference, "system">
  supportsWebGL: boolean
}) {
  return (
    <div className="relative isolate h-full overflow-hidden bg-background">
      {supportsWebGL ? (
        <ShaderBackground
          variant="water"
          speed={1}
          colorBack={theme === "dark" ? "#111111" : "#ededed"}
          colorHighlight={theme === "dark" ? "#2c2c2c" : "#ffffff"}
          className="pointer-events-none absolute inset-0 z-0"
          aria-hidden
        />
      ) : (
        <div className="auth-background-fallback" data-theme={theme} aria-hidden />
      )}
      <div className="relative z-10 h-full">{children}</div>
    </div>
  )
}
