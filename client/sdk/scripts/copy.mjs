import { copyFile, mkdir, cp } from 'node:fs/promises'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
await mkdir('dist', { recursive: true })
await copyFile('target/wasm32-unknown-unknown/release/magicchat_core.wasm', 'dist/core.wasm')
const sqlite = dirname(fileURLToPath(import.meta.resolve('@sqlite.org/sqlite-wasm')))
await cp(sqlite, 'dist/hosts/sqlite', {
  recursive: true,
  filter: (path) => !path.endsWith('node.mjs') && !path.endsWith('.d.mts'),
})

await mkdir('dist/hosts/meeting-media', { recursive: true })
await copyFile('hosts/meeting-media/LICENSE', 'dist/hosts/meeting-media/LICENSE')
