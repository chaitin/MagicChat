import assert from "node:assert/strict"
import test from "node:test"
import {
  parseStandaloneDocuments,
  isStandaloneDocumentNavigation,
  documentProviderHeaders,
  documentLoginURL,
  isStandaloneDocumentEditor,
  standaloneDocumentURL,
  DocumentIdentityNavigation,
} from "../../shared/standalone-documents.ts"
const config = {
  url: "http://docs.internal/studio/",
  origins: ["http://docs.internal"],
  identity_origin: "https://chat.example",
}
test("文档登录仅允许当前工作台或合法文档作为返回地址", () => {
  const workspace = { ...config, integrations: ["docs"] }
  assert.equal(documentLoginURL(config, config.url), config.url)
  assert.equal(
    new URL(documentLoginURL(workspace, config.url + "docs/card-1")).searchParams.get("next"),
    "/studio/docs/card-1",
  )
  for (const invalid of [
    "https://other.example/studio/",
    config.url + "auth/callback",
    config.url + "docs/a%2Fb",
    config.url + "?redirect=other",
  ]) {
    assert.throws(() => documentLoginURL(workspace, invalid), /文档地址无效/)
  }
})
test("third-party reauthentication is confined to the selected provider and callback", () => {
  const workspace = parseStandaloneDocuments({
    ...config,
    login_providers: [{ key: "company", origin: "https://sso.example" }],
  })
  const policy = new DocumentIdentityNavigation(workspace)
  const resume = "/oidc/resume?request=" + "a".repeat(43)
  const login = "https://chat.example/login?oidc_return=" + encodeURIComponent(resume)
  const start =
    "https://chat.example/api/client/auth/third-party/company/start?redirect=" +
    encodeURIComponent("/login?oidc_return=" + encodeURIComponent(resume) + "&oidc_authenticated=1")
  assert.equal(policy.request("https://sso.example/login", login), false)
  assert.equal(policy.request(start, "https://docs.internal/studio/"), false)
  assert.equal(policy.request(start.replace("company/start", "unknown/start"), login), false)
  assert.equal(policy.request(start, login), true)
  assert.equal(policy.request(start, start), true)
  assert.equal(policy.request("https://sso.example/login", start), true)
  assert.equal(policy.request("https://evil.example/login", start), false)
  assert.equal(
    policy.request(
      "https://chat.example/api/client/auth/third-party/company/callback?code=opaque&state=opaque",
      "https://sso.example/login",
    ),
    true,
  )
  assert.equal(
    policy.request(
      "https://chat.example/api/client/auth/third-party/other/callback",
      "https://sso.example/login",
    ),
    false,
  )
  assert.equal(
    policy.request("https://chat.example/api/client/me", "https://sso.example/login"),
    false,
  )
  policy.committed(login)
  assert.equal(policy.request("https://sso.example/login", login), false)
  assert.equal(policy.request(start, login), true)
  assert.equal(
    policy.request("https://sso.example/login", start, "GET", Date.now() + 11 * 60_000),
    false,
  )
})
test("standalone workspace permits only configured document and identity navigation", () => {
  const value = parseStandaloneDocuments(config)
  assert.equal(
    isStandaloneDocumentNavigation("http://docs.internal/studio/auth/callback?code=opaque", value),
    true,
  )
  assert.equal(
    isStandaloneDocumentNavigation("https://chat.example/oidc/authorize?state=opaque", value),
    true,
  )
  assert.equal(isStandaloneDocumentNavigation("https://chat.example/api/client/me", value), false)
  for (const url of [
    "https://evil.example/studio/",
    "javascript:alert(1)",
    "http://user@docs.internal/studio/",
  ])
    assert.equal(isStandaloneDocumentNavigation(url, value), false)
  for (const url of [
    "javascript:alert(1)",
    "https://evil.example/studio/",
    "http://docs.internal/studio/?token=secret",
  ])
    assert.throws(() => parseStandaloneDocuments({ ...config, url }))
})

test("external cards resolve only registered integrations into the current provider", () => {
  const workspace = parseStandaloneDocuments({ ...config, integrations: ["magicdoc"] })
  assert.equal(
    standaloneDocumentURL(workspace, { integrationId: "magicdoc", resourceId: "d1" }),
    "http://docs.internal/studio/docs/d1",
  )
  assert.throws(
    () => standaloneDocumentURL(workspace, { integrationId: "other", resourceId: "d1" }),
    /未配置/,
  )
  assert.throws(() =>
    standaloneDocumentURL(workspace, { integrationId: "magicdoc", resourceId: "../login" }),
  )
  assert.throws(() => parseStandaloneDocuments({ ...config, integrations: ["../other"] }))
})
test("provider sessions are preserved while MagicChat credentials are stripped", () => {
  const headers = documentProviderHeaders({
    Authorization: "Bearer native-secret",
    Cookie: "user_session=chat; magicdoc-lan-session=provider; admin_session=admin",
    "Content-Type": "text/html",
  })
  assert.equal(headers.Authorization, undefined)
  assert.equal(headers.Cookie, "magicdoc-lan-session=provider")
  assert.equal(headers["Content-Type"], "text/html")
})

test("editor routes conservatively require save confirmation, but the dashboard does not", () => {
  const base = config.origins[0]
  assert.equal(
    isStandaloneDocumentEditor(base + "/studio/docs/" + "a".repeat(32), config.origins),
    true,
  )
  assert.equal(isStandaloneDocumentEditor(base + "/studio/?file=old.docx", config.origins), true)
  assert.equal(isStandaloneDocumentEditor(base + "/studio/", config.origins), false)
  assert.equal(
    isStandaloneDocumentEditor("https://chat.example/studio/?doc=foo", config.origins),
    false,
  )
})
