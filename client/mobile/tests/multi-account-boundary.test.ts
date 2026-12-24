import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"

import type { AuthenticatedTarget } from "@/core/server-target"
import { createAuthenticatedScopeKey, createServerKey } from "@/data/server-key"
import {
  assertSafeAuthenticatedTarget,
  assertSecureTransport,
  isMobileCapabilityCorsOriginAllowed,
  redactSensitiveValue,
} from "@/data/auth/security-boundaries"
import { DATABASE_SCHEMA_SQL } from "../scripts/migration/legacy-schema.ts"

const sameServerAlice: AuthenticatedTarget = { id: "server-a", url: "https://chat.example.test/", userId: "alice" }
const sameServerBob: AuthenticatedTarget = { id: "server-a", url: "https://chat.example.test", userId: "bob" }
const otherServerAlice: AuthenticatedTarget = { id: "server-b", url: "https://other.example.test", userId: "alice" }

test("服务地址规范化不改变身份，不同账号的作用域保持隔离", () => {
  assert.equal(createServerKey(sameServerAlice), createServerKey({ ...sameServerAlice, url: "https://chat.example.test" }))
  assert.deepEqual(createAuthenticatedScopeKey(sameServerAlice), createAuthenticatedScopeKey({ ...sameServerAlice, url: "https://chat.example.test" }))
  assert.notDeepEqual(createAuthenticatedScopeKey(sameServerAlice), createAuthenticatedScopeKey(sameServerBob))
  assert.notDeepEqual(createAuthenticatedScopeKey(sameServerAlice), createAuthenticatedScopeKey(otherServerAlice))
})

test("历史演练使用的旧库结构按服务器和用户隔离", () => {
  const tables = ["cached_messages", "message_sync_state", "message_cache_stats", "cached_conversations", "cached_contact_directories", "cached_user_profiles", "cached_project_pages"]
  for (const table of tables) {
    const body = DATABASE_SCHEMA_SQL.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\(([\\s\\S]*?)\\);`))?.[1]
    assert.ok(body, `缺少表 ${table}`)
    assert.match(body, /PRIMARY KEY\s*\(server_key,\s*user_id(?:,|\))/)
  }
})

test("target、脱敏、传输与能力 CORS 安全边界", () => {
  assertSafeAuthenticatedTarget(sameServerAlice)
  assert.throws(() => assertSafeAuthenticatedTarget({ ...sameServerAlice, token: "secret" }))
  assert.deepEqual(redactSensitiveValue({ Authorization: "Bearer secret", nested: { token: "secret", refreshToken: "refresh-secret", refresh_token: "refresh-secret", ok: 1 } }), { Authorization: "[REDACTED]", nested: { token: "[REDACTED]", refreshToken: "[REDACTED]", refresh_token: "[REDACTED]", ok: 1 } })
  assert.doesNotThrow(() => assertSecureTransport("https://chat.example.test"))
  assert.doesNotThrow(() => assertSecureTransport("wss://chat.example.test/socket"))
  assert.doesNotThrow(() => assertSecureTransport("http://127.0.0.1:3000", true))
  assert.throws(() => assertSecureTransport("http://chat.example.test", true))
  assert.throws(() => assertSecureTransport("http://localhost:3000"))
  assert.equal(isMobileCapabilityCorsOriginAllowed(null), true)
  assert.equal(isMobileCapabilityCorsOriginAllowed("https://evil.test"), false)
  assert.equal(isMobileCapabilityCorsOriginAllowed("https://trusted.test", ["https://trusted.test"]), true)
})

test("敏感 token 不进入既有业务分发和持久化边界", async () => {
  const files = [
    "src/core/server-target.ts",
    "src/application/session/account-recovery.ts",
    "src/data/server-key.ts",
    "scripts/migration/legacy-schema.ts",
    "src/notifications/push-registration-store.ts",
    "src/notifications/push-navigation.ts",
  ]
  for (const file of files) {
    const source = await readFile(new URL(`../${file}`, import.meta.url), "utf8")
    assert.doesNotMatch(source, /\b(?:session_?token|access_?token|authorization)\b/i, `${file} 接纳了认证凭据`)
  }
})
