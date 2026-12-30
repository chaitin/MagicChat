import { spawnSync } from 'node:child_process'

// 本地 Cargo 缓存可能位于项目目录内，避免把构建机路径写入发布包。
const flags = process.env.CARGO_ENCODED_RUSTFLAGS ??
  (process.env.RUSTFLAGS ?? '').split(/ +/).filter(Boolean).join('')
const result = spawnSync('cargo', process.argv.slice(2), {
  stdio: 'inherit',
  env: {
    ...process.env,
    CARGO_ENCODED_RUSTFLAGS: [flags, '--remap-path-prefix=' + process.cwd() + '=/sdk'].filter(Boolean).join(''),
  },
})
if (result.error) throw result.error
process.exitCode = result.status ?? 1
