import { execFileSync } from "node:child_process"
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
import electron from "electron"
import { stageSDK, packageProbe } from "./sdk-probe/stage.mjs"
import { runIsolated } from "./sdk-probe/isolated.mjs"

const root = mkdtempSync(join(tmpdir(), "即应 SDK 账号-"))
const messaging = process.argv.includes("--messaging")
const packaged = process.argv.includes("--packaged")
const primary = process.argv.includes("--primary")
try {
  if (primary && process.argv[2] !== "--verify") throw Error("默认入口演练必须使用 --verify")
  if (packaged && process.argv[2] !== "--verify")
    throw Error("目录包仅供隔离验收，请使用 --verify --packaged")
  const resources = primary ? resolve("test-results/sdk-runtime/sdk") : stageSDK(root).resources
  if (primary && !packaged) cpSync(resources, join(root, "sdk"), { recursive: true })
  const types = join(
    resources,
    "node_modules/@magicchat/client-sdk/dist/hosts/desktop/accounts.d.ts",
  )
  if (!readFileSync(types, "utf8").includes("requireEmptyQueue"))
    throw Error("SDK 缺少只读启动保护，请重新编译 client/sdk")
  cpSync(resolve(primary ? "out" : "test-results/sdk-accounts/out"), join(root, "out"), {
    recursive: true,
  })
  cpSync(resolve("../integrations/dist"), join(root, "integrations"), { recursive: true })
  mkdirSync(join(root, "resources"))
  for (const icon of [
    "tray-color.png",
    "tray-color@2x.png",
    "trayTemplate.png",
    "trayTemplate@2x.png",
  ])
    cpSync(resolve("resources", icon), join(root, "resources", icon))
  const snapkit = resolve("node_modules/@chaitin/snapkit")
  if (
    messaging &&
    !process.argv.includes("--verify") &&
    existsSync(join(snapkit, "package.json"))
  ) {
    const { version } = JSON.parse(readFileSync(join(snapkit, "package.json"), "utf8"))
    const { dependencies } = JSON.parse(readFileSync(resolve("package.json"), "utf8"))
    const pinned = dependencies["@chaitin/snapkit"]
    if (!version || !pinned?.endsWith(`/v${version}/chaitin-snapkit-${version}.tgz`))
      throw Error("SnapKit 版本与 package.json 不一致，请执行 pnpm install --frozen-lockfile")
    cpSync(realpathSync(snapkit), join(root, "node_modules/@chaitin/snapkit"), { recursive: true })
  }
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      name: "jiying-sdk-accounts",
      version: "0.24.0",
      main: "out/main/index.js",
      type: "module",
    }),
  )
  if (process.argv[2] === "--verify") {
    let executable
    if (packaged) {
      const app = join(root, "app")
      mkdirSync(app)
      for (const name of ["out", "resources"])
        cpSync(join(root, name), join(app, name), { recursive: true })
      const { version, author } = JSON.parse(readFileSync(resolve("package.json"), "utf8"))
      writeFileSync(
        join(app, "package.json"),
        JSON.stringify({
          version,
          author,
          name: "jiying-sdk-validation",
          main: "out/main/index.js",
          type: "module",
          description: "即应 SDK 目录包隔离验收",
        }),
      )
      writeFileSync(join(app, "verify-only.json"), "{}")
      executable = (await packageProbe(root, { app, resources, candidate: true, primary }))
        .executable
    }
    runIsolated(root, { ...process.env }, [
      process.execPath,
      resolve("scripts/sdk-probe/verify-accounts.mjs"),
      root,
      ...(messaging ? ["--messaging"] : []),
      ...(primary ? ["--primary"] : []),
      ...(executable ? ["--executable", executable] : []),
    ])
  } else {
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    execFileSync(electron, [...(messaging ? ["--sdk-messaging"] : []), root], {
      env,
      stdio: "inherit",
    })
  }
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 3 })
}
