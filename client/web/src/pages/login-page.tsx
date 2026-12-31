import { LogIn, ArrowRight } from "@/components/icons"
import { useEffect } from "react"
import { useNavigate } from "react-router"
import { webAuth } from "@/sdk/runtime"
import { sdkError } from "@/sdk/errors"

import { Button } from "@/components/ui/button"
import { LoginForm } from "@/components/login-form"
import { Separator } from "@/components/ui/separator"
import { useAppInfo } from "@/lib/app-info-context"

const loginPrimaryButtonClass =
  "bg-(--weui-brand-3) text-white hover:bg-(--weui-brand-4) dark:text-white"

export function LoginPage() {
  const {
    appName,
    authenticated,
    emailCodeLoginEnabled,
    organizationName,
    passwordLoginEnabled,
    setAuthenticated,
    thirdPartyProviders,
  } = useAppInfo()
  const navigate = useNavigate()
  const candidate = new URLSearchParams(window.location.search).get(
    "oidc_return"
  )
  const oidcReturn =
    candidate && /^\/oidc\/resume\?request=[A-Za-z0-9_-]{43}$/.test(candidate)
      ? candidate
      : null
  const oidcAuthenticated =
    new URLSearchParams(window.location.search).get("oidc_authenticated") ===
    "1"
  const requireOIDCLogin = oidcReturn !== null
  useEffect(() => {
    if (authenticated && oidcAuthenticated && oidcReturn)
      window.location.assign(oidcReturn)
  }, [authenticated, oidcAuthenticated, oidcReturn])
  function finishLogin() {
    if (oidcReturn) {
      window.location.assign(oidcReturn)
    } else {
      navigate("/init", { replace: true })
    }
  }
  const hasThirdPartyProviders = thirdPartyProviders.length > 0

  useEffect(() => {
    if (authenticated && !requireOIDCLogin) {
      navigate("/init", { replace: true })
    }
  }, [authenticated, navigate, requireOIDCLogin])

  async function handleLogin(credentials: {
    account: string
    password: string
  }) {
    await sdkLogin({ email: credentials.account.trim(), password: credentials.password })
    setAuthenticated(true)
    finishLogin()
  }

  async function handleEmailCodeLogin(credentials: {
    code: string
    email: string
  }) {
    await sdkLogin(credentials)
    setAuthenticated(true)
    finishLogin()
  }

  async function sdkLogin(
    input: { email: string; password: string } | { email: string; code: string }
  ) {
    try {
      await (await webAuth()).login(input)
    } catch (error) {
      throw Error(sdkError(error), { cause: error })
    }
  }

  async function handleRequestEmailCode(email: string) {
    return (await webAuth()).requestEmailCode(email)
  }

  return (
    <div className="flex min-h-svh flex-col bg-background text-foreground">
      <main className="flex flex-1 items-center justify-center px-4 py-10">
        <div className="flex w-full max-w-sm flex-col gap-6">
          <div className="flex flex-col gap-2">
            <h1 className="text-left text-2xl font-medium">
              {appName} 智能协作平台
            </h1>
            <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <ArrowRight className="size-4" />
              <span>登录到{organizationName}的工作空间</span>
            </p>
          </div>
          <LoginForm
            className="w-full"
            emailCodeLoginEnabled={emailCodeLoginEnabled}
            onEmailCodeLogin={handleEmailCodeLogin}
            onLogin={handleLogin}
            onRequestEmailCode={handleRequestEmailCode}
            passwordLoginEnabled={passwordLoginEnabled}
            submitClassName={
              hasThirdPartyProviders ? undefined : loginPrimaryButtonClass
            }
            submitVariant={hasThirdPartyProviders ? "outline" : "default"}
          >
            {hasThirdPartyProviders && (
              <div className="flex flex-col gap-4">
                <div className="flex items-center gap-3 text-xs text-muted-foreground">
                  <Separator className="flex-1" />
                  <span className="shrink-0">其他登录方式</span>
                  <Separator className="flex-1" />
                </div>
                <div className="flex flex-col gap-2">
                  {thirdPartyProviders.map((provider, index) => (
                    <Button
                      asChild
                      className={
                        index === 0 ? loginPrimaryButtonClass : undefined
                      }
                      key={provider.key}
                      variant={index === 0 ? "default" : "outline"}
                    >
                      <a
                        href={`/api/client/auth/third-party/${encodeURIComponent(
                          provider.key
                        )}/start?redirect=${encodeURIComponent(oidcReturn ? `/login?oidc_return=${encodeURIComponent(oidcReturn)}&oidc_authenticated=1` : "/init")}`}
                      >
                        <LogIn data-icon="inline-start" />
                        使用 {provider.name} 登录
                      </a>
                    </Button>
                  ))}
                </div>
              </div>
            )}
          </LoginForm>
        </div>
      </main>
    </div>
  )
}
