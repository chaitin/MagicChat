import assert from "node:assert/strict";
import test from "node:test";
import { ApiRequestError } from "@/data/api-client";
import { rtcErrorCode } from "@/adapters/sdk/meetings";

test("normalizes actual mobile and browser transport errors without losing business codes", () => {
  assert.equal(
    rtcErrorCode(new ApiRequestError("连接服务器失败", { kind: "connection" })),
    "network",
  );
  assert.equal(rtcErrorCode(new TypeError("Failed to fetch")), "network");
  assert.equal(
    rtcErrorCode(new DOMException("The operation timed out", "TimeoutError")),
    "timeout",
  );
  assert.equal(
    rtcErrorCode(
      new ApiRequestError("请稍后再试", { code: "rate_limited", status: 429 }),
    ),
    "rate_limited",
  );
  assert.equal(
    rtcErrorCode(
      new ApiRequestError("账号已过期", { code: "unauthorized", status: 401 }),
    ),
    "unauthorized",
  );
  assert.equal(rtcErrorCode(new DOMException("Cancelled", "AbortError")), "");
  assert.equal(rtcErrorCode(new Error("Unexpected state")), "");
});
