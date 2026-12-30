import ArrowLeft01Icon from "@hugeicons/core-free-icons/dist/esm/ArrowLeft01Icon"
import { Redirect, useLocalSearchParams, useNavigation, useRouter } from "expo-router"
import { useRef, useState } from "react"
import { View, type TextInput } from "react-native"

import { KeyboardAwareScreen } from "@/components/layout/keyboard-aware-screen"
import { PageHeader } from "@/components/navigation/page-header"
import type { ServerConfig } from "@/core/server-model"
import { isValidServerUrl, normalizeServerUrl } from "@/core/server-model"
import { useAccountControls, type AccountControls } from "@/providers/sdk-workspace"
import { canChangeServer, validSDKServer } from "@/application/session/account-recovery"
import { useServers } from "@/providers/server-provider"
import {
  XGUIInformationBar,
  XGUIInput,
  useXGUITheme,
} from "@/xgui"

export function ServerEditorScreen() {
  const sdk = useAccountControls()
  const { serverId: serverIdParam } = useLocalSearchParams<{
    serverId?: string | string[]
  }>()
  const { isHydrated, servers } = useServers()
  const serverId = Array.isArray(serverIdParam)
    ? serverIdParam[0]
    : serverIdParam
  const server = serverId
    ? servers.find((candidate) => candidate.id === serverId)
    : null

  if (!isHydrated) return null
  if (serverId && (!server || server.isBuiltIn)) {
    return <Redirect href="/server-management" />
  }

  return sdk ? <ServerEditorForm server={server ?? null} sdk={sdk} /> : null
}

function ServerEditorForm({ server, sdk }: { server: ServerConfig | null; sdk: AccountControls }) {
  const router = useRouter()
  const navigation = useNavigation()
  const { addServer, updateServer } = useServers()
  const { colors } = useXGUITheme()
  const addressInputRef = useRef<TextInput>(null)
  const isSavingRef = useRef(false)
  const [saving, setSaving] = useState(false)
  const [name, setName] = useState(server?.name ?? "")
  const [url, setUrl] = useState(server?.url ?? "")
  const [errorMessage, setErrorMessage] = useState("")
  const isEditing = server !== null
  const saveDisabled = saving || name.trim().length === 0 || url.trim().length === 0

  function returnToServerList() {
    if (router.canGoBack()) {
      router.back()
      return
    }
    router.replace("/server-management")
  }

  async function handleSave() {
    if (isSavingRef.current) return
    isSavingRef.current = true
    setSaving(true)
    let didSave = false

    try {
      if (!name.trim() || !isValidServerUrl(url) || !validSDKServer(url)) {
        setErrorMessage("请填写服务器名称和有效的 HTTPS 地址")
        return
      }

      if (server && normalizeServerUrl(url) !== normalizeServerUrl(server.url)) {
        if (sdk.busy || !sdk.directory || !(await canChangeServer(sdk.directory, server).catch(() => false))) {
          setErrorMessage("暂时无法修改地址。如已登录此服务器，请先移除本机保存的登录。")
          return
        }
      }
      if (!navigation.isFocused()) return
      const result = server
        ? await updateServer(server.id, name, url)
        : await addServer(name, url)
      if (!navigation.isFocused()) return

      if (result.status === "save-failed") {
        setErrorMessage("服务器配置未保存，请检查本机存储后重新点击保存。")
        return
      }

      if (result.status === "unavailable") {
        setErrorMessage("无法读取原有服务器配置，为避免覆盖，暂不能保存。请重新打开应用后重试。")
        return
      }

      if (result.status === "duplicate") {
        setErrorMessage("该服务器地址已经存在")
        return
      }

      if (result.status === "invalid") {
        setErrorMessage("请填写服务器名称和有效的 HTTPS 地址")
        return
      }

      if (result.status === "not-found") {
        setErrorMessage("该服务器已不存在")
        return
      }

      didSave = true
      returnToServerList()
    } finally {
      if (!didSave) {
        isSavingRef.current = false
        setSaving(false)
      }
    }
  }

  return (
    <View style={{ backgroundColor: colors.background0, flex: 1 }}>
      <PageHeader
        actionDisabled={saveDisabled}
        actionLabel="保存"
        backIcon={ArrowLeft01Icon}
        backIconColor={colors.textPrimary}
        background={colors.background0}
        compactIconButtons
        onActionPress={() => void handleSave()}
        onBackPress={returnToServerList}
        primaryAction
        subtleButtonPress={false}
        title={isEditing ? "修改服务器" : "添加服务器"}
        titleColor={colors.textPrimary}
        titleFontSize={16}
        titleFontWeight="600"
      />
      <KeyboardAwareScreen
        contentBackground={colors.background0}
        contentStyle={{ paddingHorizontal: 18, paddingTop: 18 }}
        edges={["left", "right", "bottom"]}
      >
        <View style={{ alignSelf: "center", maxWidth: 440, width: "100%" }}>
          <View style={{ borderRadius: 8, overflow: "hidden" }}>
            <XGUIInput
              disabled={saving}
              autoCapitalize="none"
              label="名称"
              onChangeText={(value) => {
                setName(value)
                setErrorMessage("")
              }}
              onSubmitEditing={() => addressInputRef.current?.focus()}
              placeholder="服务器名称"
              returnKeyType="next"
              separator
              value={name}
            />
            <XGUIInput
              disabled={saving}
              autoCapitalize="none"
              autoComplete="url"
              autoCorrect={false}
              keyboardType="url"
              label="地址"
              onChangeText={(value) => {
                setUrl(value)
                setErrorMessage("")
              }}
              onSubmitEditing={() => void handleSave()}
              placeholder="https://example.com"
              ref={addressInputRef}
              returnKeyType="done"
              spellCheck={false}
              value={url}
            />
          </View>

          {errorMessage ? (
            <XGUIInformationBar
              floating={false}
              message={errorMessage}
              style={{ marginTop: 16 }}
              variant="warn-weak"
            />
          ) : null}
        </View>
      </KeyboardAwareScreen>
    </View>
  )
}
