import ArrowLeft01Icon from "@hugeicons/core-free-icons/dist/esm/ArrowLeft01Icon"
import { useRef, useState } from "react"
import { StyleSheet, View } from "react-native"
import { Text } from "@/components/mi-sans-text"
import { KeyboardAwareScreen } from "@/components/layout/keyboard-aware-screen"
import { PageHeader } from "@/components/navigation/page-header"
import { XGUIInformationBar, XGUIInput, useXGUITheme } from "@/xgui"

const GROUP_NAME_MAX_LENGTH = 120
const GROUP_ANNOUNCEMENT_MAX_LENGTH = 200

export function GroupEditForm({
  editingAnnouncement, canManage, initialValue, onBack, onSave,
  available = true, validField = true, nameLimit = GROUP_NAME_MAX_LENGTH,
}: {
  editingAnnouncement: boolean
  canManage: boolean
  initialValue: string
  onBack: () => void
  onSave: (value: string) => Promise<void>
  available?: boolean
  validField?: boolean
  nameLimit?: number
}) {
  const { colors } = useXGUITheme()
  const [value, setValue] = useState(initialValue)
  const [errorMessage, setErrorMessage] = useState("")
  const [saving, setSaving] = useState(false)
  const inFlight = useRef(false)
  const normalizedValue = value.trim()
  const unchanged = normalizedValue === initialValue.trim()
  const saveDisabled =
    saving ||
    !available ||
    !validField ||
    !canManage ||
    unchanged ||
    (!editingAnnouncement && normalizedValue.length === 0)
  const title = editingAnnouncement ? "修改群公告" : "修改群聊名称"

  async function handleSave() {
    if (saveDisabled || inFlight.current) return
    inFlight.current = true
    setSaving(true)
    setErrorMessage("")
    try {
      await onSave(normalizedValue)
    } catch (error) {
      const message =
        error instanceof Error ? error.message : `${title}失败，请稍后重试`
      setErrorMessage(message)
    } finally {
      inFlight.current = false
      setSaving(false)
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
        backDisabled={saving}
        onBackPress={onBack}
        primaryAction
        subtleButtonPress={false}
        title={title}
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
          {available && validField && canManage ? (
            <>
              <View style={{ borderRadius: 8, overflow: "hidden" }}>
                <XGUIInput
                  autoFocus
                  disabled={saving}
                  containerStyle={
                    editingAnnouncement ? styles.announcementContainer : undefined
                  }
                  label={editingAnnouncement ? "群公告" : "群聊名称"}
                  maxLength={
                    editingAnnouncement
                      ? GROUP_ANNOUNCEMENT_MAX_LENGTH
                      : nameLimit
                  }
                  multiline={editingAnnouncement}
                  onChangeText={(nextValue) => {
                    setValue(nextValue)
                    setErrorMessage("")
                  }}
                  onSubmitEditing={
                    editingAnnouncement ? undefined : () => void handleSave()
                  }
                  placeholder={
                    editingAnnouncement ? "输入群公告" : "输入群聊名称"
                  }
                  returnKeyType={editingAnnouncement ? "default" : "done"}
                  style={editingAnnouncement ? styles.announcementInput : undefined}
                  textAlignVertical={editingAnnouncement ? "top" : "center"}
                  value={value}
                />
              </View>
              {editingAnnouncement ? (
                <Text
                  style={[styles.count, { color: colors.textSecondary }]}
                >
                  {value.length}/{GROUP_ANNOUNCEMENT_MAX_LENGTH}
                </Text>
              ) : null}
              {errorMessage ? (
                <XGUIInformationBar
                  floating={false}
                  message={errorMessage}
                  style={{ marginTop: 16 }}
                  variant="warn-weak"
                />
              ) : null}
            </>
          ) : (
            <View style={styles.unavailable}>
              <Text style={{ color: colors.textSecondary }}>
                {!available
                  ? "群聊不存在或已不可用"
                  : !validField
                    ? "编辑项目不存在"
                    : "只有群主或管理员可以修改"}
              </Text>
            </View>
          )}
        </View>
      </KeyboardAwareScreen>
    </View>
  )
}

const styles = StyleSheet.create({
  announcementContainer: {
    alignItems: "flex-start",
    minHeight: 176,
    paddingVertical: 16,
  },
  announcementInput: {
    minHeight: 144,
  },
  count: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: 8,
    textAlign: "right",
  },
  unavailable: {
    alignItems: "center",
    paddingVertical: 48,
  },
})
