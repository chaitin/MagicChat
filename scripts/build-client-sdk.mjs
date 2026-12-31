import { spawnSync } from 'node:child_process'
import { existsSync, cpSync, mkdirSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sdk = path.join(root, 'client/sdk')
function run(command, args, cwd = sdk) {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' })
  if (result.status !== 0) process.exit(result.status ?? 1)
}
if (!existsSync(path.join(sdk, 'node_modules/typescript'))) run('npm', ['ci', '--ignore-scripts'])
// Remove retired interface modules while retaining independently built native libraries.
for (const part of ['hosts', 'typescript']) rmSync(path.join(sdk, 'dist', part), { recursive: true, force: true })
run('npm', ['run', 'build'])
// Prepared native apps resolve SDK JavaScript from this generated runtime.
// Refresh it alongside the web assets so contract changes reach both platforms.
const nativeSDK = path.join(root, 'client/mobile/modules/magicchat-sdk')
if (existsSync(path.join(nativeSDK, 'debug-runtime.native.ts'))) {
  for (const part of ['hosts', 'typescript']) {
    rmSync(path.join(nativeSDK, 'runtime', part), { recursive: true, force: true })
    cpSync(path.join(sdk, 'dist', part), path.join(nativeSDK, 'runtime', part), { recursive: true })
  }
}
// Expo Web serves module workers verbatim. Native builds embed the same WASM
// in the Rust host; no engine is evaluated on the React Native JS thread.
const mobileAssets = path.join(root, 'client/mobile/public/sdk')
rmSync(mobileAssets, { recursive: true, force: true })
mkdirSync(mobileAssets, { recursive: true })
cpSync(path.join(sdk, 'dist'), mobileAssets, { recursive: true })

const integrations = path.join(root, 'client/integrations')
if (!existsSync(path.join(integrations, 'node_modules/typescript'))) run('npm', ['ci', '--ignore-scripts'], integrations)
run(process.execPath, ['scripts/build.mjs'], integrations)
run(process.execPath, [path.join(sdk, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.json'], integrations)
const integrationAssets = path.join(root, 'client/mobile/public/integrations')
rmSync(integrationAssets, { recursive: true, force: true })
cpSync(path.join(integrations, 'dist'), integrationAssets, { recursive: true })
