import { execFile } from "node:child_process"
import { cp, mkdtemp, rm, symlink } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import path from "node:path"
import { after } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)
const require = createRequire(import.meta.url)
const projectRoot = fileURLToPath(new URL("../", import.meta.url))
let generatedProject: Promise<URL> | undefined

/** Build the actual Expo native configuration without modifying local projects. */
export function nativeProjectFixture(): Promise<URL> {
  generatedProject ??= generateNativeProject()
  return generatedProject
}

async function generateNativeProject(): Promise<URL> {
  const directory = await mkdtemp(path.join(tmpdir(), "magicchat-native-test-"))
  after(() => rm(directory, { recursive: true, force: true }))
  try {
    await Promise.all([
      cp(path.join(projectRoot, "app.json"), path.join(directory, "app.json")),
      cp(path.join(projectRoot, "package.json"), path.join(directory, "package.json")),
      cp(path.join(projectRoot, "plugins"), path.join(directory, "plugins"), { recursive: true }),
      symlink(path.join(projectRoot, "node_modules"), path.join(directory, "node_modules"), "junction"),
      symlink(path.join(projectRoot, "assets"), path.join(directory, "assets"), "junction"),
    ])
    const expoCLI = path.join(path.dirname(require.resolve("expo/package.json")), "bin/cli")
    await execFileAsync(process.execPath, [
      expoCLI, "prebuild", directory, "--no-install", "--platform", "all",
      "--skip-dependency-update", "react,react-native",
    ], {
      cwd: directory,
      env: { ...process.env, CI: "1", EXPO_NO_TELEMETRY: "1" },
      timeout: 180_000,
      maxBuffer: 4 * 1024 * 1024,
    })
    return pathToFileURL(`${directory}${path.sep}`)
  } catch (error) {
    await rm(directory, { recursive: true, force: true })
    if (error && typeof error === "object" && "stderr" in error) {
      throw new Error(`Expo native test prebuild failed:\n${String(error.stderr)}\n${"stdout" in error ? String(error.stdout) : ""}`, { cause: error })
    }
    throw error
  }
}
