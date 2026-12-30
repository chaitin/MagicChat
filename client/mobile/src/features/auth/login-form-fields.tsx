import CheckIcon from "@hugeicons/core-free-icons/dist/esm/CheckIcon"
import RefreshIcon from "@hugeicons/core-free-icons/dist/esm/RefreshIcon"
import ViewIcon from "@hugeicons/core-free-icons/dist/esm/ViewIcon"
import ViewOffIcon from "@hugeicons/core-free-icons/dist/esm/ViewOffIcon"
import { AppIcon } from "@/components/icons/app-icon"
import { iconSizes } from "@/components/icons/icon-metrics"
import { useEffect, useRef, useState } from "react"
import { Alert, Linking, Pressable, StyleSheet, View, type TextInput as NativeTextInput } from "react-native"
import { Text } from "@/components/mi-sans-text"
import { attachDigitFilter, syncPasswordMask } from "@/native/digit-input"

import { LoginMethodTabs, type LoginMethod } from "@/features/auth/login-method-tabs"
import { XGUIButton, XGUIInformationBar, XGUIInput, useXGUITheme } from "@/xgui"

const ACCOUNT_INPUT_ID = "login-account"
const EMAIL_CODE_INPUT_ID = "login-email-code"
const PASSWORD_INPUT_ID = "login-password"
const USER_AGREEMENT_URL = "https://jiying.chat/user-agreement/"
const PRIVACY_POLICY_URL = "https://jiying.chat/privacy-policy/"

// 两个运行时只共享表单呈现和焦点切换，凭据加载、校验与登录提交由各自的控制器负责。
export function LoginFormFields({
  accountInputRef,
  account,
  emailCode,
  password,
  activeLoginMethod,
  emailCodeLoginEnabled,
  passwordLoginEnabled,
  connectionFailed,
  onRetryConnection,
  areInputsUnavailable,
  isFormUnavailable,
  isSignInDisabled,
  requestingCode,
  signingIn,
  retryCodeAfter,
  legalConsentAccepted,
  setLegalConsentAccepted,
  handleAccountChange,
  handlePasswordChange,
  handleEmailCodeChange,
  handleRequestEmailCode,
  handleSignIn,
  onMethodChange,
  emailOnly = false,
}: {
  accountInputRef?: React.Ref<NativeTextInput>
  account: string
  emailCode: string
  password: string
  activeLoginMethod: LoginMethod | null
  emailCodeLoginEnabled: boolean
  passwordLoginEnabled: boolean
  connectionFailed: boolean
  onRetryConnection: () => void
  areInputsUnavailable: boolean
  isFormUnavailable: boolean
  isSignInDisabled: boolean
  requestingCode: boolean
  signingIn: boolean
  retryCodeAfter: number
  legalConsentAccepted: boolean
  setLegalConsentAccepted: (accepted: boolean) => void
  handleAccountChange: (value: string) => void
  handlePasswordChange: (value: string) => void
  handleEmailCodeChange: (value: string) => void
  handleRequestEmailCode: () => void
  handleSignIn: (method: LoginMethod) => void
  onMethodChange: (method: LoginMethod) => void
  emailOnly?: boolean
}) {
  const { colors } = useXGUITheme()
  const emailCodeInputRef = useRef<NativeTextInput>(null)
  const passwordInputRef = useRef<NativeTextInput>(null)
  const [passwordVisible, setPasswordVisible] = useState(false)
  // 切换明文显示时，React Native 会重新设置 Android 输入框的遮罩。
  useEffect(() => {
    if (activeLoginMethod === "password") syncPasswordMask(passwordInputRef.current)
  }, [activeLoginMethod, passwordVisible])
  return (
    <View style={[styles.formSurface, { backgroundColor: colors.background0 }]}>
      <View style={{ gap: 7 }}>
        <LoginMethodTabs
          activeMethod={activeLoginMethod}
          disabled={isFormUnavailable}
          emailCodeContent={
            <View style={{ gap: 18 }}>
              <View style={styles.fieldGroup}>
                <XGUIInput
                  accessibilityLabel="邮箱"
                  clearable
                  autoCapitalize="none"
                  autoComplete="email"
                  autoCorrect={false}
                  disabled={areInputsUnavailable}
                  id={ACCOUNT_INPUT_ID}
                  keyboardType="email-address"
                  label="邮箱"
                  onChangeText={handleAccountChange}
                  onSubmitEditing={() => emailCodeInputRef.current?.focus()}
                  placeholder="输入邮箱"
                  ref={accountInputRef}
                  returnKeyType="next"
                  separator
                  spellCheck={false}
                  value={account}
                />
                <XGUIInput
                  key={EMAIL_CODE_INPUT_ID}
                  accessibilityLabel="邮箱验证码"
                  autoCapitalize="none"
                  autoComplete="one-time-code"
                  autoCorrect={false}
                  disabled={areInputsUnavailable}
                  id={EMAIL_CODE_INPUT_ID}
                  keyboardType="number-pad"
                  label="验证码"
                  maxLength={8}
                  onChangeText={handleEmailCodeChange}
                  onLayout={() => attachDigitFilter(emailCodeInputRef.current)}
                  onSubmitEditing={() => void handleSignIn("email-code")}
                  placeholder="输入验证码"
                  ref={emailCodeInputRef}
                  returnKeyType="done"
                  submitBehavior="submit"
                  textContentType="oneTimeCode"
                  trailing={
                    <EmailCodeAction
                      disabled={
                        isFormUnavailable || signingIn || retryCodeAfter > 0 || account.trim().length === 0
                      }
                      label={
                        requestingCode ? "发送中" : retryCodeAfter > 0 ? `${retryCodeAfter} 秒` : "获取验证码"
                      }
                      loading={requestingCode}
                      onPress={() => void handleRequestEmailCode()}
                    />
                  }
                  value={emailCode}
                />
              </View>

              {connectionFailed ? (
                <XGUIInformationBar
                  actionAccessibilityLabel="重新连接服务器"
                  actionIcon={(color) => <AppIcon icon={RefreshIcon} color={color} size={iconSizes.small} />}
                  floating={false}
                  message="服务器无法连接"
                  onActionPress={onRetryConnection}
                  variant="warn-strong"
                />
              ) : null}
              <LegalConsent accepted={legalConsentAccepted} onAcceptedChange={setLegalConsentAccepted} />
              <LoginButton
                disabled={isSignInDisabled}
                isLoading={signingIn && activeLoginMethod === "email-code"}
                onPress={() => void handleSignIn("email-code")}
                showDisabledAppearance={!legalConsentAccepted}
                testID="email-code-login-submit-button"
              />
            </View>
          }
          emailCodeLoginEnabled={emailCodeLoginEnabled}
          onMethodChange={(method) => {
            setPasswordVisible(false)
            onMethodChange(method)
          }}
          passwordContent={
            <View style={{ gap: 18 }}>
              <View style={styles.fieldGroup}>
                <XGUIInput
                  accessibilityLabel="账号"
                  clearable
                  autoCapitalize="none"
                  autoComplete="email"
                  autoCorrect={false}
                  disabled={areInputsUnavailable}
                  id={ACCOUNT_INPUT_ID}
                  keyboardType="email-address"
                  label="账号"
                  onChangeText={handleAccountChange}
                  onSubmitEditing={() => passwordInputRef.current?.focus()}
                  placeholder={emailOnly ? "输入邮箱" : "输入邮箱或手机号"}
                  ref={accountInputRef}
                  returnKeyType="next"
                  separator
                  spellCheck={false}
                  value={account}
                />
                <XGUIInput
                  accessibilityLabel="密码"
                  autoCapitalize="none"
                  autoComplete="password"
                  disabled={areInputsUnavailable}
                  id={PASSWORD_INPUT_ID}
                  label="密码"
                  onChangeText={handlePasswordChange}
                  onLayout={() => syncPasswordMask(passwordInputRef.current)}
                  onSubmitEditing={() => void handleSignIn("password")}
                  placeholder="输入密码"
                  ref={passwordInputRef}
                  returnKeyType="done"
                  secureTextEntry={!passwordVisible}
                  submitBehavior="submit"
                  trailing={
                    <PasswordVisibilityAction
                      disabled={isFormUnavailable}
                      onPress={() => setPasswordVisible((visible) => !visible)}
                      visible={passwordVisible}
                    />
                  }
                  value={password}
                />
              </View>

              {connectionFailed ? (
                <XGUIInformationBar
                  actionAccessibilityLabel="重新连接服务器"
                  actionIcon={(color) => <AppIcon icon={RefreshIcon} color={color} size={iconSizes.small} />}
                  floating={false}
                  message="服务器无法连接"
                  onActionPress={onRetryConnection}
                  variant="warn-strong"
                />
              ) : null}
              <LegalConsent accepted={legalConsentAccepted} onAcceptedChange={setLegalConsentAccepted} />
              <LoginButton
                disabled={isSignInDisabled}
                isLoading={signingIn && activeLoginMethod === "password"}
                onPress={() => void handleSignIn("password")}
                showDisabledAppearance={!legalConsentAccepted}
                testID="password-login-submit-button"
              />
            </View>
          }
          passwordLoginEnabled={passwordLoginEnabled}
        />
      </View>
    </View>
  )
}

function LegalConsent({
  accepted,
  onAcceptedChange,
}: {
  accepted: boolean
  onAcceptedChange: (accepted: boolean) => void
}) {
  const { colors } = useXGUITheme()

  return (
    <View style={styles.legalConsent}>
      <Pressable
        accessibilityLabel="同意用户协议和隐私政策"
        accessibilityRole="checkbox"
        accessibilityState={{ checked: accepted }}
        hitSlop={8}
        onPress={() => onAcceptedChange(!accepted)}
        style={[
          styles.legalCheckbox,
          {
            backgroundColor: accepted ? colors.brand : "transparent",
            borderColor: accepted ? colors.brand : colors.foreground2,
          },
        ]}
      >
        {accepted ? <AppIcon icon={CheckIcon} color={colors.textOnColor} size={11} strokeWidth={3} /> : null}
      </Pressable>
      <Text style={[styles.legalCopy, { color: colors.textSecondary }]}>
        我已阅读并同意
        <Text
          accessibilityRole="link"
          onPress={() => openLegalDocument(USER_AGREEMENT_URL)}
          style={{ color: colors.link }}
        >
          《用户协议》
        </Text>
        和
        <Text
          accessibilityRole="link"
          onPress={() => openLegalDocument(PRIVACY_POLICY_URL)}
          style={{ color: colors.link }}
        >
          《隐私政策》
        </Text>
      </Text>
    </View>
  )
}

function openLegalDocument(url: string) {
  void Linking.openURL(url).catch(() => {
    Alert.alert("无法打开", "暂时无法打开协议页面，请稍后重试。")
  })
}

function EmailCodeAction({
  disabled,
  label,
  loading,
  onPress,
}: {
  disabled: boolean
  label: string
  loading: boolean
  onPress: () => void
}) {
  return (
    <XGUIButton
      accessibilityLabel={label}
      disabled={disabled}
      loading={loading}
      onPress={onPress}
      size="mini"
      style={styles.inputAction}
      variant="secondary"
    >
      {loading ? null : label}
    </XGUIButton>
  )
}

function PasswordVisibilityAction({
  disabled,
  onPress,
  visible,
}: {
  disabled: boolean
  onPress: () => void
  visible: boolean
}) {
  const { colors } = useXGUITheme()
  const glyph = visible ? ViewIcon : ViewOffIcon

  return (
    <Pressable
      accessibilityLabel={visible ? "隐藏密码" : "显示密码"}
      accessibilityRole="button"
      disabled={disabled}
      hitSlop={8}
      onPress={onPress}
      style={styles.passwordAction}
    >
      {({ pressed }) => {
        const color = disabled ? colors.foreground4 : pressed ? colors.textSecondary : colors.textPlaceholder

        return <AppIcon icon={glyph} color={color} size={iconSizes.small} />
      }}
    </Pressable>
  )
}

function LoginButton({
  disabled,
  isLoading,
  onPress,
  showDisabledAppearance,
  testID,
}: {
  disabled: boolean
  isLoading: boolean
  onPress: () => void
  showDisabledAppearance: boolean
  testID: string
}) {
  const { colors } = useXGUITheme()

  return (
    <XGUIButton
      accessibilityLabel="登录"
      disabled={disabled}
      loading={isLoading}
      onPress={onPress}
      style={showDisabledAppearance && !disabled ? { backgroundColor: colors.foreground5 } : undefined}
      testID={testID}
      textStyle={showDisabledAppearance && !disabled ? { color: colors.foreground4 } : undefined}
    >
      {isLoading ? "登录中…" : "登录"}
    </XGUIButton>
  )
}

const styles = StyleSheet.create({
  fieldGroup: {
    borderRadius: 8,
    overflow: "hidden",
    width: "100%",
  },
  formSurface: {
    borderRadius: 12,
    overflow: "hidden",
    width: "100%",
  },
  inputAction: {
    marginLeft: 8,
    paddingHorizontal: 8,
    width: 92,
  },
  legalCheckbox: {
    alignItems: "center",
    borderRadius: 8,
    borderWidth: 1,
    height: 16,
    justifyContent: "center",
    width: 16,
  },
  legalConsent: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: 8,
  },
  legalCopy: {
    flex: 1,
    fontSize: 13,
    lineHeight: 20,
  },
  passwordAction: {
    alignItems: "center",
    height: 40,
    justifyContent: "center",
    marginLeft: 8,
    width: 28,
  },
})
