import { app, BrowserWindow, dialog, webContents } from "electron"
import { createServer } from "node:http"
import assert from "node:assert/strict"
import { DocumentWorkspace } from "./workspace.mjs"
import { fetchOIDCBootstrap, fetchDocumentCode } from "./integrations.mjs"
app.setPath("userData", new URL("./profile", import.meta.url).pathname)
app.on("window-all-closed", () => {})
let server, main, workspace
void (async () => {
  try {
    await app.whenReady()
    console.log("Electron ready")
    const received = []
    let rejectBootstrap = false
    const transactions = new Set()
    let providerExpired = false
    const providerCookies = new Set()
    let providerCookieVersion = 0
    let providerAccount = "provider-alice"
    let accountAfterAuthorization
    let sessionChecks = 0
    let unavailable = false
    let sessionUnauthorized = false
    let savedDraft = ""
    let currentAccount = true
    let bootstrapBarrier
    const authorize = "/oidc/authorize?client_id=docs&state=fixture-state&redirect_uri="
    let next
    server = createServer(async (req, res) => {
      const url = new URL(req.url, "http://fixture")
      const providerCookie = /(?:^|;\s*)doc_session=([^;]+)/.exec(req.headers.cookie || "")?.[1]
      const authenticated = !providerExpired && providerCookies.has(providerCookie)
      received.push({ path: url.pathname, headers: req.headers })
      if (url.pathname === "/studio/auth/login") {
        next = url.searchParams.get("next")
        res.writeHead(303, {
          Location: authorize + encodeURIComponent(origin + "/studio/auth/callback"),
        })
        res.end()
        return
      }
      if (url.pathname === "/studio/auth/session") {
        sessionChecks++
        res.setHeader("Content-Type", "application/json")
        if (unavailable) {
          res.writeHead(503).end('{"error":"unavailable"}')
          return
        }
        if (sessionUnauthorized) {
          res.writeHead(401).end()
          return
        }
        res.end(
          JSON.stringify({ enabled: true, user: authenticated ? { id: providerAccount } : null }),
        )
        return
      }
      if (url.pathname === "/studio/auth/logout") {
        providerExpired = true
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end("{}")
        return
      }
      if (url.pathname === "/studio/content/draft") {
        if (!authenticated) {
          res.writeHead(401).end()
          return
        }
        if (req.method === "POST") {
          savedDraft = ""
          for await (const chunk of req) savedDraft += chunk
        }
        res.end(savedDraft)
        return
      }
      if (url.pathname === "/studio/app.js") {
        res.setHeader("Content-Type", "text/javascript")
        res.end(`
          window.loadMarker = crypto.randomUUID();
          window.locked = false;
          window.checkSession = async () => {
            const response = await fetch('/studio/auth/session');
            if (!response.ok) return;
            const value = await response.json();
            window.locked = !value.user || value.user.id !== 'provider-alice';
          };
          const channel = new BroadcastChannel('magicdoc-session');
          channel.onmessage = () => window.checkSession();
          window.saveDraft = async () => {
            const response = await fetch('/studio/content/draft', {
              method:'POST', body:document.querySelector('#draft').value
            });
            if (!response.ok) throw new Error('Save failed');
          };
          window.checkSession();
          window.magicdocAppearance={set(value){window.appearance=value}};
        `)
        return
      }
      if (url.pathname === "/api/client/auth/oidc-bootstrap") {
        let body = ""
        for await (const chunk of req) body += chunk
        const valid =
          req.method === "POST" &&
          req.headers.authorization === "Bearer fixture-token" &&
          req.headers.origin === undefined &&
          req.headers["sec-fetch-site"] === undefined &&
          req.headers.cookie === undefined
        res.setHeader("Content-Type", "application/json")
        if (!valid || rejectBootstrap) {
          res.statusCode = 401
          res.end('{"error":"invalid_token"}')
          return
        }
        const input = JSON.parse(body)
        transactions.add(input.view_transaction)
        res.end('{"code":"fixture-code"}')
        return
      }
      if (url.pathname === "/oidc/native-code") {
        let body = ""
        for await (const chunk of req) body += chunk
        const form = new URLSearchParams(body)
        if (
          form.get("code") !== "fixture-code" ||
          !transactions.delete(form.get("view_transaction"))
        ) {
          res.writeHead(400).end()
          return
        }
        assert.equal(req.headers.authorization, undefined)
        assert.equal(req.headers.cookie, undefined)
        assert.equal(req.headers.origin, undefined)
        assert.equal(req.headers["sec-fetch-site"], undefined)
        res.end(JSON.stringify({ code: "provider-code", state: "fixture-state" }))
        return
      }
      if (url.pathname === "/oidc/authorize") {
        res.writeHead(303, {
          Location: "/studio/auth/callback",
          "Set-Cookie": "user_session=private-chat-cookie; Path=/",
        })
        res.end()
        return
      }
      if (url.pathname === "/studio/auth/callback") {
        assert.equal(url.searchParams.get("code"), "provider-code")
        providerExpired = false
        if (accountAfterAuthorization) providerAccount = accountAfterAuthorization
        providerCookies.clear()
        const freshCookie = "provider-cookie-" + ++providerCookieVersion
        providerCookies.add(freshCookie)
        res.writeHead(303, {
          Location: next,
          "Set-Cookie": "doc_session=" + freshCookie + "; Path=/",
        })
        res.end()
        return
      }
      res.setHeader("Content-Type", "text/html")
      res.end(
        url.pathname === "/studio/"
          ? authenticated
            ? '<!doctype html><title>Document list</title><input id="search" value="retained search"><a id="existing" href="/studio/docs/existing">Open existing</a><script src="/studio/app.js"></script>'
            : "<!doctype html><title>Guest</title><button>登录</button>"
          : '<!doctype html><title>Document fixture</title><textarea id="draft"></textarea><script src="/studio/app.js"></script>',
      )
    })
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
    const origin = "http://127.0.0.1:" + server.address().port
    main = new BrowserWindow({ show: false, webPreferences: { sandbox: true } })
    await main.loadURL("data:text/html,<title>Chat</title><p>Chat stays here</p>")
    const chatURL = main.webContents.getURL()
    workspace = new DocumentWorkspace(
      () => main,
      new URL("./preload.cjs", import.meta.url).pathname,
    )
    const credentials = {
      targetId: "fixture",
      serverUrl: origin,
      userId: "alice",
      assertCurrent: async () => {
        if (!currentAccount) throw new Error("Account changed")
      },
      reauthenticate: async (authorize, transaction, signal) => {
        const grant = await credentials.bootstrap(authorize, transaction)
        await credentials.assertCurrent()
        const code = await fetchDocumentCode(
          {
            action: "external",
            url: origin + "/oidc/native-code",
            method: "POST",
            form: true,
            body: { code: grant.code, view_transaction: transaction },
          },
          signal,
        )
        return { callbackUrl: origin + "/studio/auth/callback?" + new URLSearchParams(code) }
      },
      bootstrap: async (authorizeUrl, transaction) => {
        const response = await fetchOIDCBootstrap(origin, {
          headers: { Authorization: "Bearer fixture-token", "Content-Type": "application/json" },
          body: JSON.stringify({ authorize_url: authorizeUrl, view_transaction: transaction }),
        })
        if (!response.ok) throw new Error("fixture bootstrap rejected")
        if (bootstrapBarrier) await bootstrapBarrier
        return response.json()
      },
      workspace: async () => ({
        url: origin + "/studio/",
        origins: [origin],
        identity_origin: origin,
        integrations: ["docs"],
      }),
    }
    const bounds = { x: 0, y: 0, width: 900, height: 650 }
    const waitFor = async (condition, message) => {
      const deadline = Date.now() + 10000
      while (!(await condition())) {
        if (Date.now() > deadline) throw Error(message)
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
    }
    // If bootstrap fails after the page initially loads, stop covering the
    // renderer with an empty native view; reopening must run the login again.
    rejectBootstrap = true
    await assert.rejects(workspace.open(credentials, { bounds }), /bootstrap rejected/)
    await waitFor(() => main.contentView.children.length === 0, "failed login hid no view")
    workspace.layout(credentials.targetId, bounds)
    assert.equal(main.contentView.children.length, 0, "layout events must not cover the retry UI")
    rejectBootstrap = false
    await workspace.warm(credentials)
    assert.equal(main.contentView.children.length, 0, "warmup must not cover chat")
    const listStart = performance.now()
    await workspace.open(credentials, { bounds })
    assert.equal(BrowserWindow.getAllWindows().length, 1, "module list stays in main window")
    assert.equal(main.contentView.children.length, 1)
    const list = main.contentView.children[0].webContents
    await waitFor(() => list.getTitle() === "Document list", "native sign-in did not render list")
    console.log("预热后打开工作台（毫秒）", Math.round(performance.now() - listStart))
    assert.equal(list.getURL(), origin + "/studio/")
    await list.executeJavaScript('document.querySelector("#existing").click()', true)
    await waitFor(
      () =>
        BrowserWindow.getAllWindows().some(
          (w) => w.webContents.getURL() === origin + "/studio/docs/existing",
        ),
      "existing document did not open outside list",
    )
    assert.equal(list.getURL(), origin + "/studio/", "list navigation must not enter editor")
    assert.equal(
      await list.executeJavaScript('document.querySelector("#search").value'),
      "retained search",
    )
    await list.executeJavaScript(
      'window.open("/studio/docs/popup", "_blank", "noopener"); undefined',
      true,
    )
    await waitFor(
      () =>
        BrowserWindow.getAllWindows().some(
          (w) => w.webContents.getURL() === origin + "/studio/docs/popup",
        ),
      "provider popup did not open",
    )
    await list.executeJavaScript(
      'window.created = window.open("about:blank", "_blank"); setTimeout(() => { window.created.opener = null; window.created.location.href = "/studio/docs/created" }, 50); undefined',
      true,
    )
    await waitFor(
      () =>
        BrowserWindow.getAllWindows().some(
          (w) => w.webContents.getURL() === origin + "/studio/docs/created",
        ),
      "async creation popup did not navigate",
    )
    for (const resourceId of ["one", "two"]) {
      const start = performance.now()
      await workspace.open(credentials, { integrationId: "docs", resourceId, bounds })
      const request = received.find((r) => r.path === "/studio/docs/" + resourceId)
      assert.ok(
        request?.headers.cookie?.includes("doc_session="),
        "the first card request must be signed in",
      )
      const card = BrowserWindow.getAllWindows().find(
        (w) => w.contentView.children[0]?.webContents.getURL() === origin + request.path,
      )
      assert.ok(card?.isVisible())
      const editor = card.contentView.children[0].webContents
      const painted = await editor.executeJavaScript(
        'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(!!document.querySelector("#draft") && !window.locked))))',
      )
      assert.ok(painted, "文档应可编辑而非显示访客页")
      console.log("卡片到编辑器双帧回执（毫秒）", Math.round(performance.now() - start))
      assert.equal(main.contentView.children.length, 1, "card must not replace embedded list")
      assert.equal(main.webContents.getURL(), chatURL, "chat route must stay unchanged")
      assert.equal(list.getURL(), origin + "/studio/")
    }
    assert.equal(BrowserWindow.getAllWindows().length, 6)
    await workspace.open(credentials, { integrationId: "docs", resourceId: "one", bounds })
    assert.equal(BrowserWindow.getAllWindows().length, 6, "same card reuses its window")
    const popup = BrowserWindow.getAllWindows().find(
      (w) => w.webContents.getURL() === origin + "/studio/docs/popup",
    )
    assert.equal(popup.webContents.getLastWebPreferences().nodeIntegration, false)
    assert.equal(popup.webContents.getLastWebPreferences().sandbox, true)
    assert.equal(await popup.webContents.executeJavaScript("typeof process"), "undefined")
    await workspace.syncTheme("dark")
    assert.equal(await popup.webContents.executeJavaScript("window.appearance"), "dark")
    const showMessage = dialog.showMessageBoxSync
    try {
      dialog.showMessageBoxSync = () => 0
      popup.close()
      assert.equal(popup.isDestroyed(), false, "cancel preserves the document")
    } finally {
      dialog.showMessageBoxSync = showMessage
    }
    const nativeAccess = await popup.webContents.executeJavaScript(
      'fetch("/api/client/info").then(() => "allowed", () => "blocked")',
    )
    assert.equal(nativeAccess, "blocked", "provider popup must not inherit native API access")
    const editorRequests = received.filter((r) => /^\/studio\/docs\//.test(r.path))
    assert.ok(editorRequests.length >= 5)
    assert.ok(
      editorRequests.every(
        (r) => !r.headers.authorization && !(r.headers.cookie || "").includes("user_session="),
      ),
    )
    assert.ok(
      editorRequests.some((r) => (r.headers.cookie || "").includes("doc_session=")),
      "provider session is retained",
    )
    assert.equal(received.filter((r) => r.path === "/api/client/auth/oidc-bootstrap").length, 2)
    await waitFor(() => sessionChecks > 0, "provider session was not checked")
    // Let the first healthy provider response reach the native account fence.
    await new Promise((resolve) => setTimeout(resolve, 100))
    const marker = await popup.webContents.executeJavaScript(`
      document.querySelector('#draft').value = 'An unsaved draft before reauthentication';
      window.loadMarker;
    `)
    const beforeRecovery = received.filter(
      (r) => r.path === "/api/client/auth/oidc-bootstrap",
    ).length
    const originalContents = webContents.getAllWebContents().length
    const checksBefore = sessionChecks
    unavailable = true
    list.emit("focus")
    await waitFor(() => sessionChecks > checksBefore, "native session probe did not run")
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(
      received.filter((r) => r.path === "/api/client/auth/oidc-bootstrap").length,
      beforeRecovery,
      "temporary session-check outages must not initiate login",
    )
    unavailable = false
    providerExpired = true
    await popup.webContents.executeJavaScript("window.checkSession()")
    assert.equal(await popup.webContents.executeJavaScript("window.locked"), true)
    // Multiple pages in this partition must share one background login.
    list.emit("focus")
    popup.webContents.emit("focus")
    await waitFor(() => !providerExpired, "expired session was not reauthenticated")
    await waitFor(
      () => webContents.getAllWebContents().length === originalContents,
      "hidden authentication browser was not disposed",
    )
    await waitFor(
      async () => !(await popup.webContents.executeJavaScript("window.locked")),
      "provider did not resume after account verification",
    )
    assert.equal(
      received.filter((r) => r.path === "/api/client/auth/oidc-bootstrap").length,
      beforeRecovery + 1,
    )
    assert.equal(
      await popup.webContents.executeJavaScript("window.loadMarker"),
      marker,
      "reauthentication must not reload the editor",
    )
    assert.equal(
      await popup.webContents.executeJavaScript("document.querySelector('#draft').value"),
      "An unsaved draft before reauthentication",
    )
    assert.equal(
      await list.executeJavaScript('document.querySelector("#search").value'),
      "retained search",
    )
    await popup.webContents.executeJavaScript("window.saveDraft()")
    assert.equal(savedDraft, "An unsaved draft before reauthentication")
    // Failed authentication keeps all editor contents and has a finite retry
    // budget even when focus repeatedly reports an expired provider session.
    const realNow = Date.now
    let offset = 0
    try {
      Date.now = () => realNow() + offset
      providerExpired = true
      sessionUnauthorized = true
      rejectBootstrap = true
      const failuresBefore = received.filter(
        (r) => r.path === "/api/client/auth/oidc-bootstrap",
      ).length
      for (let attempt = 0; attempt < 2; attempt++) {
        offset += 130_000
        list.emit("focus")
        await waitFor(
          () =>
            received.filter((r) => r.path === "/api/client/auth/oidc-bootstrap").length ===
            failuresBefore + attempt + 1,
          "bounded reauthentication retry did not run",
        )
        await waitFor(
          () => webContents.getAllWebContents().length === originalContents,
          "failed reauthentication leaked its browser",
        )
      }
      offset += 130_000
      const beforeProbe = sessionChecks
      list.emit("focus")
      await waitFor(() => sessionChecks > beforeProbe, "retry cap was not checked")
      await new Promise((resolve) => setTimeout(resolve, 100))
      assert.equal(
        received.filter((r) => r.path === "/api/client/auth/oidc-bootstrap").length,
        failuresBefore + 2,
        "a successful but immediately expired session must not reset its retry budget",
      )
      assert.equal(await popup.webContents.executeJavaScript("window.loadMarker"), marker)
      assert.equal(
        main.contentView.children[0].webContents,
        list,
        "failed background login must not hide the workspace",
      )
    } finally {
      Date.now = realNow
      rejectBootstrap = false
      providerExpired = false
      sessionUnauthorized = false
    }
    workspace.layout(credentials.targetId, null)
    assert.equal(main.contentView.children.length, 0, "switching back to chat hides list")
    workspace.layout(credentials.targetId, bounds)
    assert.equal(
      main.contentView.children[0].webContents,
      list,
      "returning to documents retains list",
    )
    const documents = BrowserWindow.getAllWindows().filter((window) => window !== main)
    workspace.closeAll()
    assert.ok(documents.every((window) => window.isDestroyed()))
    assert.equal(main.isDestroyed(), false)
    const bootstrapCount = () =>
      received.filter((r) => r.path === "/api/client/auth/oidc-bootstrap").length
    const beforeCold = bootstrapCount()
    const coldStart = performance.now()
    await workspace.open(credentials, { integrationId: "docs", resourceId: "cold", bounds })
    assert.equal(bootstrapCount(), beforeCold + 1)
    assert.equal(next, "/studio/docs/cold")
    assert.ok(received.find((r) => r.path === next)?.headers.cookie?.includes("doc_session="))
    assert.equal(main.contentView.children.length, 0)
    assert.ok(!received.some((r) => ["/oidc/authorize", "/oidc/native-session"].includes(r.path)))
    console.log("冷启动卡片到窗口打开（毫秒）", Math.round(performance.now() - coldStart))
    workspace.closeAll()
    const openFresh = async () => {
      providerExpired = false
      providerAccount = "provider-alice"
      accountAfterAuthorization = undefined
      currentAccount = true
      await workspace.open(credentials, { bounds })
      const contents = main.contentView.children[0].webContents
      await waitFor(
        async () => await contents.executeJavaScript("typeof window.checkSession === 'function'"),
        "fresh workspace did not initialize",
      )
      contents.emit("focus")
      await new Promise((resolve) => setTimeout(resolve, 100))
      return contents
    }
    // A warm view may fail a later login after its original opening resolved,
    // both before first activation and after being hidden behind another section.
    for (const activateFirst of [false, true]) {
      await workspace.warm(credentials)
      const warmed = webContents
        .getAllWebContents()
        .find((contents) => contents.getURL() === origin + "/studio/")
      assert.ok(warmed)
      if (activateFirst) {
        await workspace.open(credentials, { bounds })
        workspace.layout(credentials.targetId, null)
      }
      const beforeFailure = bootstrapCount()
      rejectBootstrap = true
      try {
        await warmed.loadURL(origin + "/studio/auth/login?next=%2Fstudio%2F").catch(() => {})
        await waitFor(() => bootstrapCount() === beforeFailure + 1, "background login did not run")
        // The rejected native exchange finishes after the navigation is cancelled.
        await new Promise((resolve) => setTimeout(resolve, 100))
      } finally {
        rejectBootstrap = false
      }
      assert.equal(main.contentView.children.length, 0, "background failure must not reveal a view")
      const beforeReopen = bootstrapCount()
      await workspace.open(credentials, { bounds })
      assert.equal(bootstrapCount(), beforeReopen + 1, "returning must retry the failed warm login")
      assert.equal(main.contentView.children[0].webContents, warmed, "retry reuses the warm view")
      assert.equal(warmed.getTitle(), "Document list")
      workspace.closeAll()
    }
    // List reconnect failures must preserve popup policies and cookies both
    // with and without another card retaining the shared request dispatcher.
    for (const withCard of [false, true]) {
      const reconnectList = await openFresh()
      await reconnectList.executeJavaScript(
        'window.open("/studio/docs/reconnect", "_blank", "noopener"); undefined',
        true,
      )
      await waitFor(
        () =>
          BrowserWindow.getAllWindows().some(
            (w) => w.webContents.getURL() === origin + "/studio/docs/reconnect",
          ),
        "reconnect popup did not open",
      )
      const editorWindow = BrowserWindow.getAllWindows().find(
        (w) => w.webContents.getURL() === origin + "/studio/docs/reconnect",
      )
      const editor = editorWindow.webContents
      await waitFor(
        async () => await editor.executeJavaScript("typeof window.saveDraft === 'function'"),
        "reconnect popup did not initialize",
      )
      const editorMarker = await editor.executeJavaScript(
        "document.querySelector('#draft').value = 'Draft survives list failure'; window.loadMarker",
      )
      const partition = editor.session
      if (withCard)
        await workspace.open(credentials, { integrationId: "docs", resourceId: "retained", bounds })
      providerExpired = true
      rejectBootstrap = true
      try {
        await reconnectList.loadURL(origin + "/studio/auth/login?next=%2Fstudio%2F").catch(() => {})
        await waitFor(() => main.contentView.children.length === 0, "list login did not fail")
        await assert.rejects(workspace.open(credentials, { bounds }), /bootstrap rejected/)
      } finally {
        rejectBootstrap = false
      }
      await waitFor(() => reconnectList.isDestroyed(), "failed list was not destroyed")
      assert.equal(editorWindow.isDestroyed(), false, "list failure must preserve editors")
      const beforeRetry = bootstrapCount()
      await workspace.open(credentials, { bounds })
      const replacementList = main.contentView.children[0].webContents
      assert.equal(replacementList.session, partition, "retry must reuse the editor partition")
      assert.equal(replacementList.getTitle(), "Document list", "retry must not show a guest list")
      assert.equal(bootstrapCount(), beforeRetry + 1, "retry must authenticate after login failure")
      assert.equal(providerExpired, false)
      assert.equal(await editor.executeJavaScript("window.loadMarker"), editorMarker)
      await editor.executeJavaScript("window.saveDraft()")
      assert.equal(savedDraft, "Draft survives list failure")
      assert.equal(
        await editor.executeJavaScript(
          'fetch("/api/client/info").then(() => "allowed", () => "blocked")',
        ),
        "blocked",
        "surviving popup must retain its request policy",
      )
      const requests = received.filter((r) => r.path === "/studio/content/draft")
      assert.ok(requests.at(-1).headers.cookie?.includes("doc_session="))
      assert.equal(requests.at(-1).headers.authorization, undefined)
      assert.ok(!requests.at(-1).headers.cookie.includes("user_session="))
      editorWindow.destroy()
      if (withCard) {
        const card = BrowserWindow.getAllWindows().find(
          (w) =>
            w.contentView.children[0]?.webContents.getURL() === origin + "/studio/docs/retained",
        )
        await card.contentView.children[0].webContents.executeJavaScript("window.saveDraft()")
        assert.ok((await partition.cookies.get({ name: "doc_session" })).length)
      }
      workspace.closeAll()
      await waitFor(
        async () => (await partition.cookies.get({ name: "doc_session" })).length === 0,
        "closing the last editor must clear its partition",
      )
    }
    // A provider account change is not an expired session to repair.
    const changed = await openFresh()
    let before = bootstrapCount()
    let checks = sessionChecks
    providerAccount = "provider-bob"
    changed.emit("focus")
    await waitFor(() => sessionChecks > checks, "provider account switch was not checked")
    await new Promise((resolve) => setTimeout(resolve, 100))
    providerExpired = true
    changed.emit("focus")
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(bootstrapCount(), before, "provider account switching must stop automatic login")
    workspace.closeAll()

    const signedOut = await openFresh()
    before = bootstrapCount()
    await signedOut.executeJavaScript(
      "fetch('/studio/auth/logout', {method:'POST'}).then(() => null)",
    )
    signedOut.emit("focus")
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(bootstrapCount(), before, "explicit logout must not be undone by recovery")
    workspace.closeAll()

    const stale = await openFresh()
    before = bootstrapCount()
    checks = sessionChecks
    currentAccount = false
    providerExpired = true
    stale.emit("focus")
    await waitFor(() => sessionChecks > checks, "expired session was not probed")
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(bootstrapCount(), before, "stale native accounts must not initiate login")
    workspace.closeAll()

    const mismatched = await openFresh()
    before = bootstrapCount()
    const mismatchMarker = await mismatched.executeJavaScript("window.loadMarker")
    await mismatched.executeJavaScript("window.locked = true")
    providerExpired = true
    accountAfterAuthorization = "provider-bob"
    mismatched.emit("focus")
    await waitFor(() => bootstrapCount() === before + 1, "mismatched recovery did not run")
    await waitFor(
      () => webContents.getAllWebContents().length === 2,
      "mismatched login browser leaked",
    )
    mismatched.emit("focus")
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(bootstrapCount(), before + 1, "mismatched recovery must not retry")
    assert.equal(
      await mismatched.executeJavaScript("window.locked"),
      true,
      "a different account must not receive the resume hint",
    )
    assert.equal(await mismatched.executeJavaScript("window.loadMarker"), mismatchMarker)
    workspace.closeAll()

    const closing = await openFresh()
    before = bootstrapCount()
    const consumed = received.filter((r) => r.path === "/oidc/native-code").length
    let release
    bootstrapBarrier = new Promise((resolve) => {
      release = resolve
    })
    providerExpired = true
    closing.emit("focus")
    await waitFor(() => bootstrapCount() === before + 1, "delayed recovery did not start")
    workspace.closeAll()
    release()
    bootstrapBarrier = undefined
    await waitFor(
      () => webContents.getAllWebContents().length === 1,
      "closing leaked an authentication browser",
    )
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(
      received.filter((r) => r.path === "/oidc/native-code").length,
      consumed,
      "a late grant must not be consumed after closing the account workspace",
    )
    console.log(
      "PASS real Electron: embedded list retained; document windows isolated; expired session reauthenticated once in background; draft retained and saved; outages ignored; retries bounded; logout and account fences honored; late grants discarded; browsers disposed",
    )
  } catch (error) {
    console.error(error)
    process.exitCode = 1
  } finally {
    workspace?.closeAll()
    if (main && !main.isDestroyed()) main.destroy()
    server?.close()
    app.exit(process.exitCode || 0)
  }
})()
