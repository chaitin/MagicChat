import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { createServer } from "node:https"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"
import { getCACertificates } from "node:tls"
import { runInNewContext } from "node:vm"
import WebSocket, { WebSocketServer } from "ws"
import ts from "typescript"
import { AuthFailure, isRecord } from "../src/shared/auth.ts"
import type { RealtimeEvent } from "../src/main/account/realtime-manager.ts"

test(
  "WSS receives shared document cards with a system-trusted local certificate",
  { timeout: 15000 },
  async (t) => {
    const directory = mkdtempSync(path.join(tmpdir(), "jiying-realtime-tls-"))
    t.after(() => rmSync(directory, { recursive: true, force: true }))
    const keyFile = path.join(directory, "key.pem")
    const certFile = path.join(directory, "cert.pem")
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=localhost",
        "-addext",
        "subjectAltName=DNS:localhost",
        "-keyout",
        keyFile,
        "-out",
        certFile,
      ],
      { stdio: "ignore" },
    )
    const certificate = readFileSync(certFile, "utf8")
    const server = createServer({ key: readFileSync(keyFile), cert: certificate })
    const sockets = new WebSocketServer({ server })
    t.after(async () => {
      for (const socket of sockets.clients) socket.terminate()
      await new Promise<void>((resolve) => sockets.close(() => server.close(() => resolve())))
    })
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    const address = server.address()
    assert.ok(address && typeof address !== "string")
    const url = `https://localhost:${address.port}`

    // An untrusted certificate must still fail validation.
    const untrusted = new WebSocket(url.replace("https:", "wss:"))
    const [failure] = await once(untrusted, "error")
    assert.match(failure.message, /self.signed|certificate/i)

    const exported: Record<string, any> = {}
    const require = createRequire(import.meta.url)
    const source = readFileSync(
      new URL("../src/main/account/realtime-manager.ts", import.meta.url),
      "utf8",
    )
    runInNewContext(
      ts.transpileModule(source, {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          esModuleInterop: true,
        },
      }).outputText,
      {
        exports: exported,
        Buffer,
        URL,
        setTimeout,
        clearTimeout,
        require: (name: string) =>
          name === "node:tls"
            ? {
                getCACertificates: (type: "default" | "system") =>
                  type === "system" ? [certificate] : getCACertificates("default"),
              }
            : name === "../../shared/auth"
              ? { AuthFailure, isRecord }
              : require(name),
      },
    )
    let received!: (event: RealtimeEvent) => void
    const delivered = new Promise<RealtimeEvent>((resolve) => {
      received = resolve
    })
    const manager = new exported.RealtimeManager({
      serverUrl: url,
      token: "fixture-token",
      synchronize: async () => undefined,
      applyPresenceEvent: () => undefined,
      applyEvent: async (event: RealtimeEvent) => {
        received(event)
      },
      onStateChange: () => undefined,
    })
    t.after(() => manager.close())
    sockets.on("connection", (socket, request) => {
      assert.equal(request.headers.authorization, "Bearer fixture-token")
      socket.send(JSON.stringify({ v: 1, kind: "event", event: "system.ready" }))
      socket.send(
        JSON.stringify({
          v: 1,
          kind: "event",
          event: "message.created",
          payload: {
            message: {
              body: { type: "card", title: "文档 - 111", url: "/documents/document/example" },
            },
          },
        }),
      )
    })
    await manager.start()
    const event = await delivered
    assert.equal(event.name, "message.created")
    assert.equal(
      (event.payload as { message: { body: { title: string } } }).message.body.title,
      "文档 - 111",
    )
  },
)
