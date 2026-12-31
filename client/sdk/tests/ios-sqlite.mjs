import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const device = process.env.SDK_IOS_TEST_DEVICE ?? process.env.RTC_IOS_TEST_DEVICE
assert.match(device ?? '', /^[a-f0-9-]{36}$/i, 'select a booted iOS simulator')
const root = fileURLToPath(new URL('../', import.meta.url))
const directory = await mkdtemp(path.join(tmpdir(), 'magicchat-ios-sqlite-'))
try {
  const binary = path.join(directory, 'sqlite-check')
  const architecture = process.arch === 'arm64' ? 'arm64' : 'x86_64'
  execFileSync('xcrun', ['--sdk', 'iphonesimulator', 'swiftc', '-target', `${architecture}-apple-ios16.4-simulator`, path.join(root, 'tests/ios-sqlite.swift'), '-o', binary], { stdio: 'inherit' })
  execFileSync('codesign', ['--force', '--sign', '-', binary], { stdio: 'inherit' })
  execFileSync('xcrun', ['simctl', 'spawn', device, binary, path.join(root, 'core/src/store/migrations')], { stdio: 'inherit', timeout: 60000 })
} finally {
  await rm(directory, { recursive: true, force: true })
}
