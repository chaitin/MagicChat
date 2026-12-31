import { createServer as createHTTPServer, request } from "node:http"
import path from "node:path"
import { createServer as createViteServer, loadConfigFromFile } from "vite"
import { expect, it, vi } from "vitest"

it("serves the configured domain and proxies OIDC writes while rejecting other hosts", async () => {
  vi.stubEnv("PUBLIC_HOSTNAME", "chat.internal")
  vi.stubEnv("ADMIN_HTTPS_PORT", "1443")
  let loaded
  try {
    loaded = await loadConfigFromFile(
      { command: "serve", mode: "development" },
      path.resolve("vite.config.ts")
    )
  } finally {
    vi.unstubAllEnvs()
  }
  if (!loaded) throw new Error("Vite configuration did not load")
  const upstream = createHTTPServer((req, res) => {
    req.resume()
    res.setHeader("Content-Type", "application/json")
    res.end(
      JSON.stringify({
        origin: req.headers.origin,
        referer: req.headers.referer,
      })
    )
  })
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve))
  const upstreamAddress = upstream.address() as import("node:net").AddressInfo
  const proxy = loaded.config.server?.proxy?.["/api"]
  if (!proxy || typeof proxy === "string") throw new Error("Missing API proxy")
  const vite = await createViteServer({
    ...loaded.config,
    configFile: false,
    plugins: [],
    logLevel: "silent",
    optimizeDeps: { noDiscovery: true, include: [] },
    server: {
      ...loaded.config.server,
      middlewareMode: true,
      hmr: false,
      proxy: {
        "/api": {
          ...proxy,
          target: `http://127.0.0.1:${upstreamAddress.port}`,
        },
      },
    },
  })
  const frontend = createHTTPServer(vite.middlewares)
  await new Promise<void>((resolve) => frontend.listen(0, "127.0.0.1", resolve))
  const address = frontend.address() as import("node:net").AddressInfo
  const send = (
    host: string,
    method = "GET",
    path = "/",
    origin = `http://${host}:20060`
  ) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = request(
        {
          hostname: "127.0.0.1",
          port: address.port,
          method,
          path,
          headers: {
            Host: `${host}:20060`,
            Origin: origin,
            Referer: `${origin}/settings/oidc`,
          },
        },
        (res) => {
          let body = ""
          res.on("data", (chunk) => {
            body += chunk
          })
          res.on("end", () => resolve({ status: res.statusCode!, body }))
        }
      )
      req.on("error", reject)
      req.end()
    })
  try {
    const page = await send("chat.internal")
    expect(page.status).toBe(200)
    expect(page.body).toContain("<html")
    for (const host of ["other.internal", "sub.chat.internal"]) {
      expect((await send(host)).status).toBe(403)
      expect((await send(host, "PUT", "/api/admin/oidc")).status).toBe(403)
    }
    const write = await send("chat.internal", "PUT", "/api/admin/oidc")
    expect(write.status).toBe(200)
    expect(JSON.parse(write.body)).toEqual({
      origin: "https://chat.internal:1443",
      referer: "https://chat.internal:1443/",
    })
    const untrusted = await send(
      "chat.internal",
      "PUT",
      "/api/admin/oidc",
      "http://other.internal:20060"
    )
    expect(JSON.parse(untrusted.body).origin).toBe(
      "http://other.internal:20060"
    )
  } finally {
    await vite.close()
    await Promise.all([
      new Promise<void>((resolve) => frontend.close(() => resolve())),
      new Promise<void>((resolve) => upstream.close(() => resolve())),
    ])
  }
})
