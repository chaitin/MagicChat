import { writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
const sdkRoot = fileURLToPath(new URL('../../', import.meta.url))
const serverRoot = resolve(sdkRoot, '../../server')
const folder = mkdtempSync(join(tmpdir(), 'sdk-go-'))
try {
  const overlay = join(folder, 'overlay.json')
  const virtual = join(serverRoot, 'internal/httpserver/independent_client_sdk_test.go')
  writeFileSync(overlay, JSON.stringify({ Replace: { [virtual]: join(sdkRoot, 'tests/server/fixture.go.txt') } }))
  const result = spawnSync(
    'go',
    [
      'test',
      '-overlay=' + overlay,
      './internal/httpserver',
      '-count=1',
      '-v',
      '-timeout=45s',
      '-run',
      '^TestIndependentSDK$',
    ],
    {
      cwd: serverRoot,
      stdio: 'inherit',
      env: { ...process.env, SDK_TEST_ROOT: sdkRoot, GOPROXY: 'off', POSTGRES_TEST_DSN: '' },
    },
  )
  process.exitCode = result.status ?? 1
} finally {
  rmSync(folder, { recursive: true })
}
