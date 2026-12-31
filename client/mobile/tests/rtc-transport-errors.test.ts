import assert from "node:assert/strict";
import test from "node:test";
import { SDKError } from "../../integrations/typescript/common/types.ts";
import { rtcErrorCode } from "@/adapters/sdk/meetings";

test("normalizes actual mobile and browser transport errors without losing business codes", () => {
  assert.equal(rtcErrorCode(new SDKError("network")), "network");
  assert.equal(rtcErrorCode(new TypeError("Failed to fetch")), "network");
  assert.equal(
    rtcErrorCode(new DOMException("The operation timed out", "TimeoutError")),
    "timeout",
  );
  assert.equal(
    rtcErrorCode(new SDKError("http:429:rate_limited")),
    "rate_limited",
  );
  assert.equal(
    rtcErrorCode(new SDKError("http:401:unauthorized")),
    "unauthorized",
  );
  assert.equal(rtcErrorCode(new DOMException("Cancelled", "AbortError")), "");
  assert.equal(rtcErrorCode(new Error("Unexpected state")), "");
});
