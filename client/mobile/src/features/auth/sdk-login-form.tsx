import { useEffect, useState } from "react"
import type { AppInfo } from "@/core/models"
import { LoginFormFields } from "@/features/auth/login-form-fields"
import { resolveLoginMethod, type LoginMethod } from "@/features/auth/login-method-tabs"
import { useXGUIToast } from "@/xgui"
import type { LoginCredentials } from "@/adapters/sdk/contracts"

export type LoginMethods = Pick<AppInfo, "emailCodeLoginEnabled" | "passwordLoginEnabled">

type Props = {
  initialEmail?: string
  methods: LoginMethods
  busy: boolean
  retryAt: number
  onRequestCode: (email: string) => void
  onSubmit: (credentials: LoginCredentials) => void
  connectionFailed?: boolean
  onRetryConnection?: () => void
}

export function SDKLoginForm({
  initialEmail = "",
  methods,
  busy,
  retryAt,
  onRequestCode,
  onSubmit,
  connectionFailed = false,
  onRetryConnection,
}: Props) {
  const toast = useXGUIToast()
  const [accepted, setAccepted] = useState(false)
  const [operation, setOperation] = useState<"code" | "login">()
  const [preferredMethod, setPreferredMethod] = useState<LoginMethod>("email-code")
  // 即使邮箱提示晚于用户输入到达，也不能替换手动输入（包括主动清空）。
  const [edited, setAddress] = useState<string>()
  const address = edited ?? initialEmail
  const [code, setCode] = useState("")
  const [password, setPassword] = useState("")
  const [remaining, setRemaining] = useState(0)
  const email = address.trim()
  const method = resolveLoginMethod({ ...methods, preferredMethod })
  const canLogin =
    !busy && !!email && (method === "email-code" ? code.length === 8 : method === "password" && !!password)

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    function update() {
      const seconds = Math.max(0, Math.ceil((retryAt - Date.now()) / 1000))
      setRemaining(seconds)
      if (seconds) timer = setTimeout(update, 1000)
    }
    update()
    return () => clearTimeout(timer)
  }, [retryAt])

  function clearSecrets() {
    setCode("")
    setPassword("")
  }

  function submit(requested: LoginMethod) {
    if (!canLogin || requested !== method || connectionFailed) return
    if (!accepted) {
      toast.show({ message: "请先阅读并同意用户协议和隐私政策", modal: false, type: "text" })
      return
    }
    setOperation("login")
    clearSecrets()
    onSubmit(method === "email-code" ? { email, code } : { email, password })
  }

  return (
    <LoginFormFields
      {...methods}
      activeLoginMethod={method}
      account={address}
      emailCode={code}
      password={password}
      emailOnly
      connectionFailed={connectionFailed}
      onRetryConnection={() => onRetryConnection?.()}
      areInputsUnavailable={busy}
      isFormUnavailable={busy || connectionFailed}
      isSignInDisabled={!canLogin || connectionFailed}
      requestingCode={busy && operation === "code"}
      signingIn={busy && operation === "login"}
      retryCodeAfter={remaining}
      legalConsentAccepted={accepted}
      setLegalConsentAccepted={setAccepted}
      handleAccountChange={(value) => {
        setAddress(value)
        clearSecrets()
      }}
      handlePasswordChange={(value) => {
        setAddress(address)
        setPassword(value)
      }}
      handleEmailCodeChange={(value) => {
        setAddress(address)
        setCode(value.replace(/[^0-9]/g, "").slice(0, 8))
      }}
      handleRequestEmailCode={() => {
        if (busy || !email || remaining || connectionFailed) return
        setAddress(address)
        setOperation("code")
        onRequestCode(email)
      }}
      handleSignIn={submit}
      onMethodChange={(next) => {
        if (next !== method) clearSecrets()
        setPreferredMethod(next)
        toast.hide()
      }}
    />
  )
}
