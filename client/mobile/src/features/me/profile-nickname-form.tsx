import ArrowLeft01Icon from "@hugeicons/core-free-icons/dist/esm/ArrowLeft01Icon"
import { useState } from "react"
import { View } from "react-native"
import { KeyboardAwareScreen } from "@/components/layout/keyboard-aware-screen"
import { PageHeader } from "@/components/navigation/page-header"
import { XGUIInformationBar, XGUIInput, useXGUITheme } from "@/xgui"

export function ProfileNicknameForm({ initialNickname, saving, errorMessage, onBack, onSave, onClearError }: {
  initialNickname: string
  saving: boolean
  errorMessage: string
  onBack: () => void
  onSave: (nickname: string) => Promise<void>
  onClearError: () => void
}) {
  const { colors } = useXGUITheme()
  const [nickname, setNickname] = useState(initialNickname)
  const normalizedNickname = nickname.trim()
  const unchanged = normalizedNickname === initialNickname.trim()
  function submit() {
    if (!saving && !unchanged) void onSave(normalizedNickname)
  }
  return (
    <View style={{ backgroundColor: colors.background0, flex: 1 }}>
      <PageHeader
        actionDisabled={saving || unchanged}
        actionLabel="保存"
        backIcon={ArrowLeft01Icon}
        backIconColor={colors.textPrimary}
        background={colors.background0}
        compactIconButtons
        onActionPress={submit}
        onBackPress={onBack}
        primaryAction
        subtleButtonPress={false}
        title="修改昵称"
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
              autoFocus
              label="昵称"
              maxLength={64}
              onChangeText={(value) => {
                setNickname(value)
                onClearError()
              }}
              onSubmitEditing={submit}
              placeholder="输入昵称"
              returnKeyType="done"
              value={nickname}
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
