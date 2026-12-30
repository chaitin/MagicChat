import { useLayoutEffect, useRef, useState } from "react"
import * as ImagePicker from "expo-image-picker"
import { StyleSheet, View } from "react-native"
import { AppAvatar } from "@/components/avatar/app-avatar"
import { KeyboardAwareScreen } from "@/components/layout/keyboard-aware-screen"
import { AppHeader } from "@/components/navigation/app-header"
import type { ClientUser } from "@/core/models"
import type { ServerTarget } from "@/core/server-target"
import { prepareAvatar } from "@/data/users/avatar-image"
import { type MediaPermissionKind, requestPermissionForUserAction } from "@/features/permissions/media-permission"
import { MediaPermissionSettingsDialog } from "@/components/permissions/media-permission-settings-dialog"
import { XGUIActionSheet, XGUILoadingIcon, XGUIList, XGUIListItem, useXGUITheme } from "@/xgui"

type AvatarHandlers = {
  onUpload: (uri: string) => Promise<void>
  onError: (error: unknown) => void
}

export function AvatarChooser({ open, onOpenChange, onUpload, onError, onSaving, savingAvatar, title = "修改头像" }: AvatarHandlers & {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaving: (busy: boolean) => void
  savingAvatar: boolean
  title?: string
}) {
  const live = useRef(false)
  const busy = useRef(false)
  useLayoutEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])
  const [permissionSettingsRequired, setPermissionSettingsRequired] =
    useState<MediaPermissionKind | null>(null)

  async function chooseAvatar(source: "camera" | "library") {
    if (savingAvatar || busy.current || !live.current) return
    busy.current = true
    onSaving(true)
    try {
      if (source === "camera") {
        const permission = await requestPermissionForUserAction(
          ImagePicker.getCameraPermissionsAsync,
          ImagePicker.requestCameraPermissionsAsync
        )
        if (!live.current) return
        if (permission === "denied") return
        if (permission === "settings") {
          setPermissionSettingsRequired("camera")
          return
        }
      }

      const options: ImagePicker.ImagePickerOptions = {
        allowsEditing: true,
        aspect: [1, 1],
        mediaTypes: ["images"],
        quality: 1,
      }
      const result =
        source === "camera"
          ? await ImagePicker.launchCameraAsync(options)
          : await ImagePicker.launchImageLibraryAsync(options)
      if (result.canceled || !live.current) return
      const asset = result.assets[0]
      if (!asset) return
      const prepared = await prepareAvatar(asset)
      try {
        if (live.current) await onUpload(prepared.uri)
      } finally { prepared.cleanup() }
    } catch (error) {
      if (live.current) onError(error)
    } finally {
      busy.current = false
      if (live.current) onSaving(false)
    }
  }

  return <>
    <MediaPermissionSettingsDialog kind={permissionSettingsRequired} onCancel={() => setPermissionSettingsRequired(null)} />
    <XGUIActionSheet
      actions={[
        { deferUntilClosed: true, disabled: savingAvatar, label: "拍照", onPress: () => void chooseAvatar("camera") },
        { deferUntilClosed: true, disabled: savingAvatar, label: "从相册选择", onPress: () => void chooseAvatar("library") },
      ]}
      onOpenChange={onOpenChange}
      open={open}
      title={title}
    />
  </>
}

export function ProfileView({ currentUser, session, onBack, onNickname, onDeactivate, onUpload, onError, onSaving }: AvatarHandlers & {
  currentUser: Pick<ClientUser, "id" | "name" | "nickname" | "email" | "phone" | "avatar"> | null | undefined
  session: ServerTarget
  onBack: () => void
  onNickname: () => void
  onDeactivate?: () => void
  onSaving?: (busy: boolean) => void
}) {
  const { colors } = useXGUITheme()
  const [savingAvatar, setSavingAvatar] = useState(false)
  const [avatarSheetOpen, setAvatarSheetOpen] = useState(false)
  const [deactivationSheetOpen, setDeactivationSheetOpen] = useState(false)
  const displayName = currentUser?.nickname.trim() || currentUser?.name.trim() || currentUser?.email || "当前账号"
  return (
    <View style={[styles.screen, { backgroundColor: colors.background0 }]}>
      <AppHeader onBackPress={onBack} title="个人信息" />
      <KeyboardAwareScreen contentBackground={colors.background0} edges={[]}>
        <View style={{ alignSelf: "center", maxWidth: 440, width: "100%" }}>
          <XGUIList size="large">
            <XGUIListItem
              disabled={savingAvatar}
              minHeight={96}
              onPress={() => setAvatarSheetOpen(true)}
              title="头像"
              trailing={
                <View style={styles.avatarTrailing}>
                  <AppAvatar accessibilityLabel={displayName} avatar={currentUser?.avatar} entityId={currentUser?.id} server={session} size="$7" type="user" />
                  {savingAvatar ? (
                    <XGUILoadingIcon color={colors.textPlaceholder} size={20} />
                  ) : null}
                </View>
              }
            />
          </XGUIList>
          <XGUIList size="large">
            <XGUIListItem
              disabled={savingAvatar}
              onPress={onNickname}
              title="昵称"
              value={currentUser?.nickname.trim() || "未设置"}
              valuePlaceholder={!currentUser?.nickname.trim()}
            />
            <XGUIListItem
              separator
              title="姓名"
              value={currentUser?.name.trim() || "未设置"}
              valuePlaceholder={!currentUser?.name.trim()}
            />
            <XGUIListItem
              separator
              title="邮箱"
              value={currentUser?.email.trim() || "未设置"}
              valuePlaceholder={!currentUser?.email.trim()}
            />
            <XGUIListItem
              separator
              title="手机"
              value={currentUser?.phone.trim() || "未设置"}
              valuePlaceholder={!currentUser?.phone.trim()}
            />
          </XGUIList>
          {onDeactivate ? <XGUIList size="large">
            <XGUIListItem centerContent destructive onPress={() => setDeactivationSheetOpen(true)} title="注销账号" />
          </XGUIList> : null}
        </View>
      </KeyboardAwareScreen>

      <AvatarChooser
        open={avatarSheetOpen}
        onOpenChange={setAvatarSheetOpen}
        onSaving={(busy) => { setSavingAvatar(busy); onSaving?.(busy) }}
        savingAvatar={savingAvatar}
        onUpload={onUpload}
        onError={onError}
      />
      {onDeactivate ? <XGUIActionSheet
        actions={[{ deferUntilClosed: true, destructive: true, label: "继续注销", onPress: onDeactivate }]}
        description="注销后账号将无法登录，无法自行恢复；如需恢复请联系管理员。"
        onOpenChange={setDeactivationSheetOpen}
        open={deactivationSheetOpen}
        title="注销账号"
      /> : null}
    </View>
  )
}

const styles = StyleSheet.create({
  avatarTrailing: { alignItems: "center", flexDirection: "row", gap: 13 },
  screen: {
    flex: 1,
  },
})
