import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
const manifest = fileURLToPath(new URL('../Cargo.toml', import.meta.url))
const result = spawnSync(
  'cargo',
  [
    'build',
    '--locked',
    '--manifest-path',
    manifest,
    '--target',
    'wasm32-unknown-unknown',
    '--release',
  ],
  { cwd: tmpdir(), stdio: 'inherit' },
)
if (result.status !== 0) process.exit(result.status ?? 1)
await import('./copy.mjs')
