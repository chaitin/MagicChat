import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { Alert, BackHandler, Modal, View } from "react-native"
import { useIsFocused, useRouter } from "expo-router"
import { GestureHandlerRootView } from "react-native-gesture-handler"
import { ContentState } from "@/components/feedback/content-state"
import { AppHeader } from "@/components/navigation/app-header"
import { ProfileView } from "@/features/me/profile-view"
import { ProfileNicknameForm } from "@/features/me/profile-nickname-form"
import { XGUIOverlayHost, type XGUIOverlayHostHandle } from "@/xgui/components/xgui-overlay-host"
import { useXGUITheme } from "@/xgui"
import type { AccountScope, SDKClient, SelfProfile } from "@/adapters/sdk/contracts"
import { sdkAvatarServer } from "@/adapters/sdk/target"

export function SDKSelfProfile({
  session,
  onClose,
  inline = false,
  nickname = false,
}: {
  session: AccountScope<{ account: Pick<SDKClient["account"], "getMe" | "updateProfile" | "uploadAvatar"> }>
  onClose: () => void
  inline?: boolean
  nickname?: boolean
}) {
  const { client, account } = session
  const focused = useIsFocused()
  const router = useRouter()
  const { colors } = useXGUITheme()
  const [server] = useState(() => sdkAvatarServer(account))
  const [user, setUser] = useState<SelfProfile | null>()
  const [editing, setEditing] = useState(nickname)
  const [error, setError] = useState("")
  const [saving, setSaving] = useState(false)
  const busy = useRef(false)
  const live = useRef(false)
  const overlay = useRef<XGUIOverlayHostHandle>(null)
  useLayoutEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [client])
  useEffect(() => {
    if (!focused) return
    let active = true
    void client.account.getMe().then(
      (value) => {
        if (active) setUser(value.id === account.userId ? value : null)
      },
      () => {
        if (active) setUser(null)
      },
    )
    return () => {
      active = false
    }
  }, [client, account.userId, focused])

  function back() {
    if (overlay.current?.requestClose() || busy.current || saving) return
    if (editing && !nickname) {
      setEditing(false)
      setError("")
    } else onClose()
  }
  useEffect(() => {
    if (!inline || !focused) return
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      back()
      return true
    })
    return () => sub.remove()
  })
  async function save(update: { nickname: string } | { source: string }) {
    if (!live.current || busy.current || user?.id !== account.userId) return
    busy.current = true
    setSaving(true)
    setError("")
    try {
      const next =
        "nickname" in update
          ? await client.account.updateProfile(update)
          : await client.account.uploadAvatar(update)
      if (!live.current) return
      if (next.id !== account.userId) {
        setUser(null)
        return
      }
      setUser(next)
      if (nickname) onClose()
      else setEditing(false)
    } catch (reason) {
      if (!live.current) return
      const code = (reason as { code?: string })?.code
      const message =
        code === "nickname_editing_disabled"
          ? "服务器不允许修改昵称。"
          : code === "offline"
            ? "当前离线，暂时无法保存。"
            : code === "invalid_nickname"
              ? "昵称格式不符合服务器要求。"
              : "保存结果未确认，请重新打开个人信息核对，避免重复提交。"
      if ("nickname" in update) setError(message)
      else Alert.alert("修改头像", message)
    } finally {
      busy.current = false
      if (live.current) setSaving(false)
    }
  }
  const view = (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <XGUIOverlayHost ref={overlay}>
        {!user ? (
          <View style={{ flex: 1, backgroundColor: colors.background0 }}>
            <AppHeader title="个人信息" onBackPress={back} />
            <ContentState
              loading={user === undefined}
              message={user === undefined ? "正在加载个人信息" : "无法读取当前账号资料，请联网后重新打开。"}
            />
          </View>
        ) : editing ? (
          <ProfileNicknameForm
            initialNickname={user.nickname}
            onBack={back}
            saving={saving}
            errorMessage={error}
            onClearError={() => setError("")}
            onSave={(nickname) => save({ nickname })}
          />
        ) : (
          <ProfileView
            currentUser={user}
            session={server}
            onBack={back}
            onNickname={() => (inline ? router.push("/profile-nickname") : setEditing(true))}
            onDeactivate={inline ? () => router.push("/account-deactivation") : undefined}
            onUpload={(source) => save({ source })}
            onSaving={setSaving}
            onError={() =>
              Alert.alert("未能处理头像", "请选择符合要求的 PNG、JPG 或 WebP 图片，原图不超过 5 MiB。")
            }
          />
        )}
      </XGUIOverlayHost>
    </GestureHandlerRootView>
  )
  return inline ? (
    view
  ) : (
    <Modal visible onRequestClose={back}>
      {view}
    </Modal>
  )
}
