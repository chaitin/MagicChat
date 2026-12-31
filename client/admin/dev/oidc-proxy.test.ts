import { describe, expect, it } from "vitest"
import { oidcProxyHeaders } from "./oidc-proxy"

const target = "https://10.10.6.234:1443"
describe("OIDC development proxy provenance", () => {
  it.each(["localhost", "127.0.0.1", "[::1]"])(
    "adapts the same-origin local page on %s",
    (host) => {
      expect(
        oidcProxyHeaders(
          {
            host: `${host}:20060`,
            origin: `http://${host}:20060`,
            referer: `http://${host}:20060/settings/oidc`,
            "sec-fetch-site": "same-origin",
          },
          target
        )
      ).toEqual({ origin: target, referer: `${target}/` })
    }
  )
  it("supports browsers that send only a same-origin Referer", () => {
    expect(
      oidcProxyHeaders(
        {
          host: "localhost:20060",
          referer: "http://localhost:20060/settings/oidc",
        },
        target
      )?.origin
    ).toBe(target)
  })
  it("adapts the configured LAN hostname without trusting other LAN addresses", () => {
    const target = "https://10.10.6.234:1443"
    const headers = {
      host: "10.10.6.234:20060",
      origin: "http://10.10.6.234:20060",
      referer: "http://10.10.6.234:20060/settings/oidc",
    }
    // Browsers can omit Fetch Metadata over plain HTTP on a LAN address.
    expect(oidcProxyHeaders(headers, target)).toEqual({
      origin: target,
      referer: `${target}/`,
    })
    for (const untrusted of [
      {
        ...headers,
        host: "10.10.6.235:20060",
        origin: "http://10.10.6.235:20060",
      },
      { ...headers, origin: "http://10.10.6.235:20060" },
      { ...headers, referer: "https://evil.example/" },
      { ...headers, "sec-fetch-site": "cross-site" },
      { ...headers, origin: "http://10.10.6.234:20061" },
    ]) {
      expect(oidcProxyHeaders(untrusted, target)).toBeUndefined()
    }
  })
  it.each([
    { host: "localhost:20060", origin: "https://evil.example" },
    { host: "localhost:20060", origin: "null" },
    { host: "localhost:20060", origin: "http://localhost:20061" },
    { host: "evil.example:20060", origin: "http://evil.example:20060" },
    { host: "localhost:20060", origin: "http://127.0.0.1:20060" },
    {
      host: "localhost:20060",
      origin: "http://localhost:20060",
      referer: "https://evil.example",
    },
    {
      host: "localhost:20060",
      origin: "http://localhost:20060",
      "sec-fetch-site": "cross-site",
    },
    {
      host: "localhost:20060",
      origin: "http://localhost:20060",
      "sec-fetch-site": "same-site",
    },
    { host: "localhost:20060", origin: "http://user:pass@localhost:20060" },
    { host: "localhost:20060" },
  ])("does not adapt untrusted provenance %j", (headers) => {
    expect(oidcProxyHeaders(headers, target)).toBeUndefined()
  })
})

// Exercise Vite's actual HTTP proxy so changeOrigin, request routing and header
// forwarding are covered along with the provenance predicate above.
describe("Vite OIDC proxy integration", () => {
  it("adapts OIDC writes and preserves untrusted or unrelated requests", async () => {
    const { createServer: createHTTPServer, request } =
      await import("node:http")
    const { createServer: createViteServer } = await import("vite")
    const { configureOIDCProxy } = await import("./oidc-proxy")
    const upstream = createHTTPServer((req, res) => {
      req.resume()
      res.setHeader("Content-Type", "application/json")
      res.end(
        JSON.stringify({
          origin: req.headers.origin,
          referer: req.headers.referer,
          method: req.method,
        })
      )
    })
    await new Promise<void>((resolve) =>
      upstream.listen(0, "127.0.0.1", resolve)
    )
    const address = upstream.address() as import("node:net").AddressInfo
    const vite = await createViteServer({
      configFile: false,
      logLevel: "silent",
      optimizeDeps: { noDiscovery: true, include: [] },
      appType: "custom",
      server: {
        middlewareMode: true,
        hmr: false,
        proxy: {
          "/api": {
            target: `http://127.0.0.1:${address.port}`,
            changeOrigin: true,
            configure: configureOIDCProxy(target),
          },
        },
      },
    })
    const frontend = createHTTPServer(vite.middlewares)
    await new Promise<void>((resolve) =>
      frontend.listen(0, "127.0.0.1", resolve)
    )
    const frontAddress = frontend.address() as import("node:net").AddressInfo
    const send = (
      method: string,
      path: string,
      origin: string,
      site = "same-origin",
      host = "localhost:20060"
    ) =>
      new Promise<Record<string, string>>((resolve, reject) => {
        const req = request(
          {
            hostname: "127.0.0.1",
            port: frontAddress.port,
            method,
            path,
            headers: {
              Host: host,
              Origin: origin,
              Referer: `${origin}/settings/oidc`,
              "Sec-Fetch-Site": site,
              "Content-Type": "application/json",
              "Content-Length": "2",
            },
          },
          (res) => {
            let body = ""
            res.on("data", (chunk) => {
              body += chunk
            })
            res.on("end", () => {
              try {
                resolve(JSON.parse(body))
              } catch (e) {
                reject(
                  new Error(
                    `${method} ${path}: HTTP ${res.statusCode}, body ${body}`,
                    { cause: e }
                  )
                )
              }
            })
          }
        )
        req.on("error", reject)
        req.end("{}")
      })
    try {
      for (const [method, path] of [
        ["PUT", "/api/admin/oidc"],
        ["POST", "/api/admin/oidc/clients"],
        ["PUT", "/api/admin/oidc/clients/docs"],
        ["DELETE", "/api/admin/oidc/clients/docs"],
        ["POST", "/api/admin/oidc/signing-keys/rotate"],
      ]) {
        expect(await send(method, path, "http://localhost:20060")).toEqual({
          origin: target,
          referer: `${target}/`,
          method,
        })
        expect(
          await send(
            method,
            path,
            "http://10.10.6.234:20060",
            "",
            "10.10.6.234:20060"
          )
        ).toEqual({ origin: target, referer: `${target}/`, method })
      }
      expect(
        (
          await send(
            "PUT",
            "/api/admin/oidc",
            "https://evil.example",
            "cross-site"
          )
        ).origin
      ).toBe("https://evil.example")
      expect(
        (
          await send(
            "PUT",
            "/api/admin/settings/info",
            "http://localhost:20060"
          )
        ).origin
      ).toBe("http://localhost:20060")
      expect(
        (await send("PUT", "/api/admin/oidc-other", "http://localhost:20060"))
          .origin
      ).toBe("http://localhost:20060")
    } finally {
      await vite.close()
      await Promise.all([
        new Promise<void>((resolve) => frontend.close(() => resolve())),
        new Promise<void>((resolve) => upstream.close(() => resolve())),
      ])
    }
  })
})
