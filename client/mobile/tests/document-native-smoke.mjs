import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { documentSessionRecoveryScript } from "../../shared/document-session-recovery.ts";
import { createIntegrations } from "../../integrations/dist/typescript/integrations.js";
import { desktopIntegrationHost } from "../../integrations/dist/hosts/integration-desktop.js";
import { liveDocumentProvider } from "./document-live-provider.mjs";

const root = path.resolve(import.meta.dirname, "..");
const temporary = await mkdtemp(path.join(os.tmpdir(), "document-native-"));
const platform = process.argv[2] ?? "ios";
assert.ok(["ios", "android"].includes(platform));
const device =
  platform === "ios"
    ? process.env.DOCUMENT_IOS_DEVICE
    : process.env.ANDROID_SERIAL;
assert.ok(
  device,
  "Set DOCUMENT_IOS_DEVICE or ANDROID_SERIAL to a booted test simulator",
);
const bundle = "cloud.baizhi.documents.tests";
let installed = false,
  client,
  server,
  live;
let cleanupNative = () => {};
let expired = false,
  cookie = "initial",
  saved = "",
  scripts = 0,
  nativeExchanges = 0;
const transactions = new Set();
const paths = [];
const result = Promise.withResolvers();
const painted = Promise.withResolvers();
let origin;
let loginStart, cardStart, cardRequest, cardReady;
const issuer = "https://identity.invalid";
const bodyOf = async (request) => {
  let value = "";
  for await (const chunk of request) value += chunk;
  return value;
};
try {
  live = process.env.DOCUMENT_LIVE_AUTH
    ? await liveDocumentProvider(process.env.DOCUMENT_LIVE_AUTH)
    : null;
  client = live?.client;
  server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, origin);
      paths.push(url.pathname);
      if (url.pathname === "/favicon.ico") return response.writeHead(204).end();
      if (!live && url.pathname === "/host/open") {
        cardStart = performance.now();
        const target = await client.documents.open({
          integrationId: "magicdoc",
          resourceId: "native",
        });
        response.end(target.url);
        return;
      }
      if (!live && url.pathname === "/host/paint") {
        cardReady = performance.now();
        painted.resolve();
        response.end("{}");
        return;
      }
      if (url.pathname === "/host/authorize") {
        const input = JSON.parse(await bodyOf(request));
        const value = await client.documents.reauthenticate(input);
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify(value));
        return;
      }
      if (live && url.pathname === "/host/config") {
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify(live.config));
        return;
      }
      if (url.pathname === "/host/expire") {
        if (!live) await painted.promise;
        expired = true;
        response.end("{}");
        return;
      }
      if (url.pathname === "/host/result") {
        result.resolve(JSON.parse(await bodyOf(request)));
        response.end("{}");
        return;
      }
      const authenticated =
        !expired &&
        (request.headers.cookie ?? "").includes("doc_session=" + cookie);
      if (url.pathname === "/studio/auth/session") {
        response.setHeader("Content-Type", "application/json");
        response.end(
          JSON.stringify({
            enabled: true,
            user: authenticated ? { id: "provider-alice" } : null,
          }),
        );
        return;
      }
      if (url.pathname === "/studio/auth/login") {
        loginStart ??= performance.now();
        assert.equal(url.searchParams.get("next"), "/studio/");
        response.writeHead(303, {
          "Set-Cookie": "transaction=binding; Path=/; HttpOnly; SameSite=Lax",
          Location:
            issuer +
            "/oidc/authorize?client_id=magicdoc&state=state&redirect_uri=" +
            encodeURIComponent(origin + "/studio/auth/callback"),
        });
        response.end();
        return;
      }
      if (url.pathname === "/studio/auth/callback") {
        assert.ok(
          request.headers.cookie?.includes("transaction=binding"),
          "original WebView transaction cookie is required",
        );
        assert.equal(url.searchParams.get("code"), "one-use-authorization");
        assert.equal(url.searchParams.get("state"), "state");
        cookie = "recovered";
        expired = false;
        response.writeHead(303, {
          "Set-Cookie": "doc_session=recovered; Path=/; HttpOnly; SameSite=Lax",
          Location: "/studio/",
        });
        response.end();
        return;
      }
      if (url.pathname === "/recovery.js") {
        scripts++;
        response.setHeader("Content-Type", "text/javascript");
        response.end(
          documentSessionRecoveryScript(origin, "native-document-smoke"),
        );
        return;
      }
      if (url.pathname === "/studio/save") {
        assert.ok(
          authenticated,
          "saving requires the recovered provider cookie",
        );
        if (request.method === "POST") saved = await bodyOf(request);
        response.end(saved);
        return;
      }
      response.setHeader("Content-Type", "text/html");
      if (url.pathname === "/studio/") {
        assert.ok(authenticated, "工作台首开必须已登录");
        response.end(
          '<!doctype html><title>工作台</title><script>if (window.top === window) requestAnimationFrame(() => requestAnimationFrame(() => fetch("/host/open").then(r => r.text()).then(url => location.replace(url))))</script>',
        );
        return;
      }
      assert.equal(url.pathname, "/studio/docs/native");
      cardRequest = performance.now();
      assert.ok(authenticated, "文档首请求必须已登录");
      response.end(
        '<!doctype html><meta name="viewport" content="width=device-width"><textarea id="draft">unsaved native draft</textarea><script>window.loadMarker="original-editor";requestAnimationFrame(()=>requestAnimationFrame(()=>fetch("/host/paint")))</script><script src="/recovery.js"></script>',
      );
    } catch (error) {
      result.reject(error);
      response.writeHead(500).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = "http://127.0.0.1:" + server.address().port;
  client =
    live?.client ??
    (await createIntegrations({
      serverId: "fixture",
      serverUrl: "https://chat.test",
      userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      host: desktopIntegrationHost(async (operation) => {
        if (operation.path === "/documents/workspace")
          return {
            url: origin + "/studio/",
            origins: [origin],
            identity_origin: issuer,
            integrations: ["magicdoc"],
          };
        if (operation.path === "/auth/oidc-bootstrap") {
          transactions.add(operation.body.view_transaction);
          return {
            code: "one-use-bootstrap",
            consume_url: issuer + "/oidc/native-session",
          };
        }
        assert.equal(operation.url, issuer + "/oidc/native-code");
        assert.equal(operation.headers.Authorization, undefined);
        assert.ok(transactions.delete(operation.body.view_transaction));
        nativeExchanges++;
        return { code: "one-use-authorization", state: "state" };
      }),
    }));
  if (platform === "ios") {
    const run = (...args) =>
      execFileSync("xcrun", args, { encoding: "utf8", timeout: 60000 });
    const application = path.join(temporary, "DocumentRecoveryTests.app");
    await mkdir(application);
    const sdk = run("--sdk", "iphonesimulator", "--show-sdk-path").trim();
    run(
      "--sdk",
      "iphonesimulator",
      "swiftc",
      "-swift-version",
      "5",
      "-sdk",
      sdk,
      "-target",
      (process.arch === "arm64" ? "arm64" : "x86_64") +
        "-apple-ios16.4-simulator",
      "-parse-as-library",
      path.join(root, "tests/ios/DocumentSessionRecoveryTests.swift"),
      "-o",
      path.join(application, "DocumentRecoveryTests"),
    );
    await writeFile(
      path.join(application, "Info.plist"),
      `<?xml version="1.0"?><plist version="1.0"><dict>
    <key>CFBundleIdentifier</key><string>${bundle}</string><key>CFBundleExecutable</key><string>DocumentRecoveryTests</string>
    <key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>1</string><key>CFBundleShortVersionString</key><string>1.0</string>
    <key>MinimumOSVersion</key><string>16.4</string><key>LSRequiresIPhoneOS</key><true/><key>UILaunchScreen</key><dict/>
    <key>NSAppTransportSecurity</key><dict><key>NSAllowsArbitraryLoads</key><true/></dict></dict></plist>`,
    );
    execFileSync("codesign", ["--force", "--sign", "-", application], {
      stdio: "pipe",
    });
    run("simctl", "install", device, application);
    installed = true;
    cleanupNative = () => run("simctl", "uninstall", device, bundle);
    execFileSync("xcrun", ["simctl", "launch", device, bundle], {
      encoding: "utf8",
      env: {
        ...process.env,
        SIMCTL_CHILD_DOC_RECOVERY_FIXTURE: origin,
        SIMCTL_CHILD_DOC_RECOVERY_LIVE: live ? "1" : "0",
      },
    });
  } else {
    assert.ok(device.startsWith("emulator-"), "Use a disposable emulator");
    const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
    assert.ok(sdk, "Set ANDROID_HOME to the Android SDK");
    const adb = (...args) =>
      execFileSync(
        path.join(sdk, "platform-tools/adb"),
        ["-s", device, ...args],
        { encoding: "utf8", timeout: 60000 },
      );
    assert.equal(adb("shell", "getprop", "ro.kernel.qemu").trim(), "1");
    assert.equal(adb("shell", "getprop", "sys.boot_completed").trim(), "1");
    const tools = path.join(sdk, "build-tools/35.0.0");
    const androidJar = path.join(sdk, "platforms/android-35/android.jar");
    const classes = path.join(temporary, "classes"),
      dex = path.join(temporary, "dex");
    await mkdir(classes);
    await mkdir(dex);
    execFileSync(
      "javac",
      [
        "--release",
        "11",
        "-classpath",
        androidJar,
        "-d",
        classes,
        path.join(root, "tests/android/DocumentSessionRecoveryActivity.java"),
      ],
      { stdio: "pipe" },
    );
    const classFiles = execFileSync("find", [classes, "-name", "*.class"], {
      encoding: "utf8",
    })
      .trim()
      .split("\n");
    execFileSync(
      path.join(tools, "d8"),
      ["--lib", androidJar, "--min-api", "26", "--output", dex, ...classFiles],
      { stdio: "pipe" },
    );
    const manifest = path.join(temporary, "AndroidManifest.xml"),
      apk = path.join(temporary, "test.apk");
    await writeFile(
      manifest,
      `<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="${bundle}">
      <uses-sdk android:minSdkVersion="26" android:targetSdkVersion="35"/><uses-permission android:name="android.permission.INTERNET"/>
      <application android:usesCleartextTraffic="true" android:label="Document recovery test" android:theme="@android:style/Theme.Material.Light.NoActionBar">
      <activity android:name=".DocumentSessionRecoveryActivity" android:exported="true"><intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent-filter></activity>
      </application></manifest>`,
    );
    execFileSync(
      path.join(tools, "aapt2"),
      ["link", "-I", androidJar, "--manifest", manifest, "-o", apk],
      { stdio: "pipe" },
    );
    execFileSync("zip", ["-j", apk, path.join(dex, "classes.dex")], {
      stdio: "pipe",
    });
    const keystore = path.join(temporary, "debug.keystore");
    execFileSync(
      "keytool",
      [
        "-genkeypair",
        "-keystore",
        keystore,
        "-storepass",
        "android",
        "-keypass",
        "android",
        "-alias",
        "androiddebugkey",
        "-dname",
        "CN=Android Debug",
        "-keyalg",
        "RSA",
        "-validity",
        "1",
      ],
      { stdio: "pipe" },
    );
    execFileSync(
      path.join(tools, "apksigner"),
      ["sign", "--ks", keystore, "--ks-pass", "pass:android", apk],
      { stdio: "pipe" },
    );
    const port = String(server.address().port);
    adb("reverse", "tcp:" + port, "tcp:" + port);
    cleanupNative = () => {
      if (installed) adb("uninstall", bundle);
      adb("reverse", "--remove", "tcp:" + port);
    };
    adb("install", apk);
    installed = true;
    adb(
      "shell",
      "am",
      "start",
      "-n",
      bundle + "/.DocumentSessionRecoveryActivity",
      "--es",
      "fixture",
      origin,
      "--ez",
      "live",
      live ? "true" : "false",
    );
  }
  const timeout = setTimeout(
    () => result.reject(new Error("Native recovery smoke test timed out")),
    live ? 160000 : 50000,
  );
  let outcome;
  try {
    outcome = await result.promise;
  } finally {
    clearTimeout(timeout);
  }
  if (process.env.DOCUMENT_RESULT_FILE)
    await writeFile(
      process.env.DOCUMENT_RESULT_FILE,
      JSON.stringify(
        {
          platform,
          provider: live?.config.origin,
          ...outcome,
          exchanges: live?.exchanges(),
        },
        null,
        2,
      ),
    );
  assert.equal(
    outcome.passed,
    true,
    outcome.message +
      " requests=" +
      JSON.stringify(paths) +
      " nativeExchanges=" +
      (live?.exchanges() ?? nativeExchanges),
  );
  if (live)
    assert.equal(live.exchanges(), 2, "one initial login and one recovery");
  else {
    assert.equal(nativeExchanges, 2, "一次首开登录，一次过期恢复");
    assert.equal(paths.filter((p) => p === "/studio/docs/native").length, 1);
    assert.ok(cardReady > cardStart && cardStart > loginStart);
    console.log(
      platform,
      "登录到工作台双帧（毫秒）",
      Math.round(cardStart - loginStart),
      "打开到文档请求（毫秒）",
      Math.round(cardRequest - cardStart),
      "打开到文档双帧回执（毫秒）",
      Math.round(cardReady - cardStart),
    );
    assert.equal(saved, "unsaved native draft");
    assert.equal(
      scripts,
      1,
      "sandboxed recovery iframe must not load provider scripts",
    );
  }
  console.log("PASS " + platform + " simulator: " + outcome.message);
} finally {
  await client?.close();
  server?.closeAllConnections();
  server?.close();
  cleanupNative();
  await rm(temporary, { recursive: true, force: true });
}
