import ArrowLeft01Icon from "@hugeicons/core-free-icons/dist/esm/ArrowLeft01Icon"
import { useEffect, useRef, useState } from "react"
import { View } from "react-native"
import { Text } from "@/components/mi-sans-text"
import { KeyboardAwareScreen } from "@/components/layout/keyboard-aware-screen"
import { PageHeader } from "@/components/navigation/page-header"
import { normalizeDeactivationCode } from "@/features/me/account-deactivation-model"
import { XGUIButton, XGUIInformationBar, XGUIInput, useXGUITheme, useXGUIToast } from "@/xgui"

export function AccountDeactivationForm({email, send, confirm, onBack, status}: {
  email: string
  send: () => Promise<number | undefined>
  confirm: (code:string) => Promise<boolean>
  onBack: () => void
  status?: string
}) {
  const { colors } = useXGUITheme()
  const toast = useXGUIToast()
  const [code, setCode] = useState("")
  const [retrySeconds, setRetrySeconds] = useState(0)
  const [sending, setSending] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [errorMessage, setErrorMessage] = useState("")
  const pending = useRef(false)
  useEffect(() => {
    if (retrySeconds <= 0) return
    const timer = setTimeout(() => setRetrySeconds((value) => Math.max(0, value - 1)), 1000)
    return () => clearTimeout(timer)
  }, [retrySeconds])
  async function requestCode() {
    if (pending.current || retrySeconds > 0) return
    pending.current = true
    setSending(true)
    setErrorMessage("")
    try {
      const seconds = await send()
      if (seconds === undefined) return
      setRetrySeconds(seconds)
      toast.show({ message: "验证码已发送", modal: false, type: "success" })
    } catch (error) {
      const message = error instanceof Error ? error.message : "发送验证码失败，请稍后重试"
      setErrorMessage(message)
      toast.show({ message, modal: false, type: "error" })
    } finally { pending.current = false; setSending(false) }
  }

  async function submit() {
    if (pending.current || code.length !== 8) return
    pending.current = true
    setSubmitting(true)
    setErrorMessage("")
    try {
      if (await confirm(code)) return
    } catch (error) {
      const message = error instanceof Error ? error.message : "注销账号失败，请稍后重试"
      setErrorMessage(message)
      toast.show({ message, modal: false, type: "error" })
    }
    pending.current = false
    setSubmitting(false)
  }

  return (
    <View style={{ backgroundColor: colors.background0, flex: 1 }}>
      <PageHeader backDisabled={submitting || sending} backIcon={ArrowLeft01Icon} backIconColor={colors.textPrimary} background={colors.background0} compactIconButtons onBackPress={onBack} title="注销账号" titleColor={colors.textPrimary} titleFontSize={16} titleFontWeight="600" />
      <KeyboardAwareScreen contentBackground={colors.background0} contentStyle={{ paddingHorizontal: 18, paddingTop: 18 }} edges={["left", "right", "bottom"]}>
        <View style={{ alignSelf: "center", gap: 18, maxWidth: 440, width: "100%" }}>
          <Text style={{ color: colors.textSecondary, fontSize: 15, lineHeight: 23 }}>验证码将发送至当前账号邮箱：{email}</Text>
          <View style={{ borderRadius: 8, overflow: "hidden" }}>
            <XGUIInput
              autoComplete="one-time-code"
              autoFocus
              disabled={submitting}
              keyboardType="number-pad"
              label="验证码"
              maxLength={8}
              onChangeText={(value) => { setCode(normalizeDeactivationCode(value)); setErrorMessage("") }}
              placeholder="输入8位数字验证码"
              textContentType="oneTimeCode"
              trailing={<XGUIButton disabled={sending || retrySeconds > 0 || submitting} loading={sending} onPress={() => void requestCode()} size="mini" variant="secondary">{retrySeconds > 0 ? `${retrySeconds}秒` : "发送验证码"}</XGUIButton>}
              value={code}
            />
          </View>
          {errorMessage || status ? <XGUIInformationBar floating={false} message={errorMessage || status || ""} variant="warn-weak" /> : null}
          <XGUIButton disabled={code.length !== 8 || submitting || sending} loading={submitting} onPress={() => void submit()} variant="danger">注销账号</XGUIButton>
        </View>
      </KeyboardAwareScreen>
    </View>
  )
}
