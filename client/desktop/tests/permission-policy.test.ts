import assert from "node:assert/strict"
import test from "node:test"
import { isAllowedMainWindowPermission } from "../src/main/permission-policy.ts"

test("allows notifications from the main frame of the main window", () => {
  assert.equal(isAllowedMainWindowPermission("notifications", true, true), true)
})

test("rejects notification access outside the main window's main frame", () => {
  assert.equal(isAllowedMainWindowPermission("notifications", false, true), false)
  assert.equal(isAllowedMainWindowPermission("notifications", true, false), false)
})

test("allows media only in the main window main frame", () => {
  for (const permission of ["media", "display-capture"]) {
    assert.equal(isAllowedMainWindowPermission(permission, true, true), true)
    assert.equal(isAllowedMainWindowPermission(permission, false, true), false)
    assert.equal(isAllowedMainWindowPermission(permission, true, false), false)
  }
})

test("keeps unrelated web permissions disabled", () => {
  assert.equal(isAllowedMainWindowPermission("geolocation", true, true), false)
})
