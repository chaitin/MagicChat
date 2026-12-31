import { createHash, randomBytes } from "node:crypto"
import { createServer, type ServerResponse } from "node:http"
import type { NativeAuthorize } from "@magicchat/client-sdk/desktop"
import { AuthFailure } from "../../shared/auth.ts"

type BrowserLogin = NonNullable<Parameters<NativeAuthorize>[0]["desktopBrowser"]>
const cancelled = () => new AuthFailure("cancelled", "已取消第三方登录")

function answer(response: ServerResponse, status: number, message: string) {
  response.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    Connection: "close",
  })
  // 只使用固定文案，不在页面里回显授权码或第三方返回值。
  response.end(
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>即应登录</title><body><h1>即应登录</h1><p>' +
      message +
      "</p></body></html>",
  )
}

// 每次授权单独占用系统分配的 IPv4 回环端口。校验值只交给 SDK，浏览器只知道 S256 摘要。
export function authorizeInBrowser(
  serverUrl: string,
  provider: string,
  browser: BrowserLogin,
  signal: AbortSignal,
  open: (url: string) => Promise<void>,
): ReturnType<NativeAuthorize> {
  const url = new URL(browser.startUrl)
  if (
    !/^[a-z0-9][a-z0-9._-]*$/i.test(provider) ||
    browser.startUrl !==
      serverUrl + "/api/client/auth/third-party/" + provider + "/desktop/start" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
  )
    throw new AuthFailure("invalid_callback", "第三方登录地址不匹配")
  if (signal.aborted) throw cancelled()
  const state = randomBytes(32).toString("base64url")
  const verifier = randomBytes(32).toString("base64url")
  return new Promise((resolve, reject) => {
    let host = "",
      finished = false,
      redeeming = false
    const server = createServer(
      { maxHeaderSize: 4096, headersTimeout: 5000, requestTimeout: 10000 },
      (request, response) => {
        if (
          finished ||
          redeeming ||
          request.method !== "GET" ||
          request.socket.remoteAddress !== "127.0.0.1" ||
          request.headers.host !== host ||
          !request.url?.startsWith("/oauth/callback?")
        )
          return answer(response, 404, "此页面不可用。")
        const params = new URLSearchParams(request.url.slice(request.url.indexOf("?") + 1))
        const code = params.get("code"),
          error = params.get("error")
        if (
          params.size !== 2 ||
          params.get("state") !== state ||
          !(
            (code && /^[A-Za-z0-9_-]{43}$/.test(code)) ||
            error === "access_denied" ||
            error === "login_failed"
          )
        )
          return answer(response, 400, "无效的授权请求。请返回即应重试。")
        if (!code) {
          answer(response, 200, "授权未完成。可以关闭此页面并返回即应。")
          finish(() =>
            reject(
              error === "access_denied"
                ? cancelled()
                : new AuthFailure("third_party_failed", "第三方授权失败，请重新登录"),
            ),
          )
          return
        }
        redeeming = true
        void browser.redeem(code, verifier).then(
          (result) => {
            if (finished) return
            answer(response, 200, "授权已完成，可以关闭此页面并返回即应。")
            finish(() => resolve(result))
          },
          () => {
            if (finished) return
            answer(response, 400, "授权未完成。请返回即应重新登录。")
            finish(() =>
              reject(new AuthFailure("invalid_callback", "无法验证浏览器授权，请重新登录")),
            )
          },
        )
      },
    )
    function finish(done: () => void) {
      if (finished) return
      finished = true
      signal.removeEventListener("abort", abort)
      server.close()
      done()
    }
    function abort() {
      server.closeAllConnections()
      finish(() => reject(cancelled()))
    }
    server.maxConnections = 12
    server.setTimeout(25000)
    server.on("error", () =>
      finish(() =>
        reject(new AuthFailure("third_party_unavailable", "无法启动本机登录回调，请重试")),
      ),
    )
    signal.addEventListener("abort", abort, { once: true })
    server.listen({ host: "127.0.0.1", port: 0, exclusive: true }, async () => {
      // 取消可能先于异步监听完成，不能留下一个无人接收的端口。
      if (finished) {
        server.close()
        return
      }
      const address = server.address()
      if (!address || typeof address === "string") return abort()
      host = "127.0.0.1:" + address.port
      url.searchParams.set("port", String(address.port))
      url.searchParams.set("state", state)
      url.searchParams.set(
        "code_challenge",
        createHash("sha256").update(verifier).digest("base64url"),
      )
      try {
        await open(url.href)
      } catch {
        finish(() =>
          reject(
            new AuthFailure("third_party_unavailable", "无法打开系统默认浏览器，请检查浏览器设置"),
          ),
        )
      }
    })
  })
}
