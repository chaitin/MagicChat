import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const temporary = await mkdtemp(path.join(os.tmpdir(), "magicchat-rtc-ios-"));
const bundle = "cloud.baizhi.rtc.tests." + randomUUID().replaceAll("-", "");
let device = process.env.RTC_IOS_TEST_DEVICE;
let created = false;
let installationAttempted = false;
const run = (...args) =>
  execFileSync("xcrun", args, {
    encoding: "utf8",
    timeout: 60000,
    maxBuffer: 8 * 1024 * 1024,
  });
try {
  const application = path.join(temporary, "RTCBridgeTests.app");
  await mkdir(application);
  const sdk = run("--sdk", "iphonesimulator", "--show-sdk-path").trim();
  const architecture = process.arch === "arm64" ? "arm64" : "x86_64";
  run(
    "--sdk",
    "iphonesimulator",
    "swiftc",
    "-swift-version",
    "5",
    "-sdk",
    sdk,
    "-target",
    architecture + "-apple-ios16.4-simulator",
    "-parse-as-library",
    path.join(root, "modules/rtc-system/ios/CallBridge.swift"),
    path.join(
      root,
      "modules/rtc-system/ios/RTCRemoteNotificationHandler.swift",
    ),
    path.join(root, "tests/ios/RTCBridgeTests.swift"),
    "-o",
    path.join(application, "RTCBridgeTests"),
  );
  await writeFile(
    path.join(application, "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${bundle}</string>
<key>CFBundleExecutable</key><string>RTCBridgeTests</string>
<key>CFBundleName</key><string>RTCBridgeTests</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>MinimumOSVersion</key><string>16.4</string>
<key>LSRequiresIPhoneOS</key><true/>
<key>UILaunchScreen</key><dict/>
</dict></plist>`,
  );
  execFileSync("codesign", ["--force", "--sign", "-", application], {
    stdio: "pipe",
  });
  if (!device) {
    const runtimes = JSON.parse(run("simctl", "list", "runtimes", "--json"))
      .runtimes.filter(
        (runtime) => runtime.isAvailable && runtime.name.startsWith("iOS "),
      )
      .sort((a, b) =>
        a.version.localeCompare(b.version, undefined, { numeric: true }),
      );
    const runtime = process.env.RTC_IOS_TEST_RUNTIME
      ? runtimes.find(
          (value) => value.identifier === process.env.RTC_IOS_TEST_RUNTIME,
        )
      : runtimes.at(-1);
    assert.ok(runtime, "an available iOS Simulator runtime is required");
    const type = runtime.supportedDeviceTypes.find((value) =>
      value.name.startsWith("iPhone"),
    );
    assert.ok(type, "an iPhone Simulator device type is required");
    device = run(
      "simctl",
      "create",
      "MagicChat RTC test",
      type.identifier,
      runtime.identifier,
    ).trim();
    created = true;
    run("simctl", "boot", device);
  }
  console.log("INFO waiting for iOS Simulator " + device);
  await new Promise((resolve, reject) => {
    let bootOutput = "";
    const child = execFile(
      "xcrun",
      ["simctl", "bootstatus", device, "-b"],
      { timeout: 240000 },
      (error) => {
        if (error) reject(error);
        else if (bootOutput.includes("Data Migration Failed"))
          reject(
            new Error(
              "iOS Simulator data migration failed before RTC tests started",
            ),
          );
        else resolve();
      },
    );
    child.stdout.on("data", (data) => {
      bootOutput += data;
      process.stdout.write(data);
    });
    child.stderr.on("data", (data) => process.stderr.write(data));
  });
  installationAttempted = true;
  run("simctl", "install", device, application);
  let output;
  try {
    output = run(
      "simctl",
      "launch",
      "--console",
      "--terminate-running-process",
      device,
      bundle,
    );
  } catch (error) {
    output = String(error.stdout ?? "");
    process.stdout.write(output);
    throw error;
  }
  process.stdout.write(output);
  const result = output.match(/RTC_IOS_RESULT (\{[^\n]+\})/);
  assert.ok(result, "native iOS runner must report test results");
  assert.equal(
    JSON.parse(result[1]).failures,
    0,
    "native iOS regression failed",
  );
} finally {
  if (device) {
    if (installationAttempted) {
      try {
        run("simctl", "uninstall", device, bundle);
      } catch {}
    }
    if (created) {
      try {
        run("simctl", "shutdown", device);
      } catch {}
      run("simctl", "delete", device);
    }
  }
  await rm(temporary, { recursive: true, force: true });
}
