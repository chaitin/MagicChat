import { render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { LoginPage } from "./login-page"

const mocks = vi.hoisted(() => ({
  authenticated: false,
  navigate: vi.fn(),
  login: vi.fn(),
  setAuthenticated: vi.fn(),
}))
vi.mock("react-router", async (original) => ({
  ...(await original<typeof import("react-router")>()),
  useNavigate: () => mocks.navigate,
}))
vi.mock("@/lib/app-info-context", () => ({
  useAppInfo: () => ({
    appName: "MagicChat",
    authenticated: mocks.authenticated,
    emailCodeLoginEnabled: false,
    organizationName: "Test",
    passwordLoginEnabled: true,
    setAuthenticated: mocks.setAuthenticated,
    thirdPartyProviders: [{ key: "enterprise", name: "Enterprise" }],
  }),
}))
vi.mock("@/lib/client-auth", () => ({
  clientLogin: mocks.login,
  clientEmailCodeLogin: vi.fn(),
  requestClientEmailCode: vi.fn(),
}))

describe("OIDC login continuation", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.authenticated = false
    window.history.replaceState({}, "", "/login")
  })

  it("preserves the server continuation across enterprise login", () => {
    const resume = `/oidc/resume?request=${"a".repeat(43)}`
    window.history.replaceState(
      {},
      "",
      `/login?oidc_return=${encodeURIComponent(resume)}`
    )
    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>
    )
    const link = screen.getByRole("link", { name: /Enterprise/ })
    const url = new URL(link.getAttribute("href")!, window.location.origin)
    const target = new URL(
      url.searchParams.get("redirect")!,
      window.location.origin
    )
    expect(target.pathname).toBe("/login")
    expect(target.searchParams.get("oidc_return")).toBe(resume)
    expect(target.searchParams.get("oidc_authenticated")).toBe("1")
  })

  it.each([
    "https://evil.example/oidc/resume?request=anything",
    "//evil.example/oidc/resume?request=anything",
    `/oidc/resume?request=${"a".repeat(43)}&next=https://evil.example`,
    `/oidc/resume?request=${"a".repeat(43)}#fragment`,
  ])("rejects unsafe login return %s", (target) => {
    window.history.replaceState(
      {},
      "",
      `/login?oidc_return=${encodeURIComponent(target)}`
    )
    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>
    )
    const link = screen.getByRole("link", { name: /Enterprise/ })
    const url = new URL(link.getAttribute("href")!, window.location.origin)
    expect(url.searchParams.get("redirect")).toBe("/init")
  })

  it("shows authentication for an OIDC continuation even with an existing login", () => {
    mocks.authenticated = true
    window.history.replaceState(
      {},
      "",
      `/login?oidc_return=${encodeURIComponent(`/oidc/resume?request=${"a".repeat(43)}`)}`
    )
    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>
    )
    expect(mocks.navigate).not.toHaveBeenCalled()
  })

  it("keeps the normal authenticated login redirect", async () => {
    mocks.authenticated = true
    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>
    )
    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith("/init", { replace: true })
    )
  })
})
