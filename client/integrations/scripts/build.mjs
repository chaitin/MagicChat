import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
const manifest = fileURLToPath(new URL('../core/Cargo.toml', import.meta.url))
const r = spawnSync(
  'cargo',
  [
    'build',
    '--locked',
    '--release',
    '--target',
    'wasm32-unknown-unknown',
    '--manifest-path',
    manifest,
  ],
  { cwd: tmpdir(), stdio: 'inherit' },
)
if (r.status !== 0) process.exit(r.status ?? 1)
mkdirSync('dist', { recursive: true })
copyFileSync(
  'core/target/wasm32-unknown-unknown/release/magicchat_integrations_core.wasm',
  'dist/integrations.wasm',
)
copyFileSync('package.json', 'dist/package.json')
mkdirSync('dist/hosts/meeting-media', { recursive: true })
copyFileSync('hosts/meeting-media/LICENSE', 'dist/hosts/meeting-media/LICENSE')
