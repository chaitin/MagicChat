import { normalizeDocumentCardMetadata } from "../../sdk/typescript/document-card.ts"
import assert from "node:assert/strict"
import test from "node:test"
import { documentCardPresentation, meetingCardPresentation } from "../../shared/resource-card.ts"
import { normalizeDesktopMessageDetails } from "../src/main/account/message-normalizer.ts"
import { normalizeMeetingReference } from "../../shared/meeting-reference.ts"

test("native and uploaded Office documents remain distinguishable after normalization", () => {
  for (const [format, label] of [
    ["docx", "Word 文档"],
    ["xlsx", "Excel 表格"],
    ["pptx", "PowerPoint 演示文稿"],
  ]) {
    const body: any = normalizeDesktopMessageDetails({
      body: {
        type: "card",
        title: "预算",
        description: label,
        url: "/documents/external/docs/file",
        format,
        source: "upload",
      },
    }).body
    assert.equal(body.format, format)
    assert.equal(body.source, "upload")
    assert.equal(documentCardPresentation(body)?.label, label)
  }
  const uploaded = normalizeDocumentCardMetadata({ format: ".XLSX", source: "upload" })
  const native = normalizeDocumentCardMetadata({ format: "xlsx", source: "native" })
  const card = { url: "/documents/external/docs/file", description: "" }
  assert.equal(documentCardPresentation({ ...card, ...uploaded })?.label, "Excel 表格")
  assert.equal(documentCardPresentation({ ...card, ...native })?.label, "在线表格")
  assert.deepEqual(normalizeDocumentCardMetadata({ format: "unknown", source: "native" }), {})
})
test("meeting records retain type and duration without claiming a stale invitation is live", () => {
  const reference = normalizeMeetingReference({
    session_id: "11111111-1111-4111-8111-111111111111",
    purpose: "session_ended",
    version: 2,
    kind: "meeting",
    media_mode: "video",
    duration_seconds: 125,
  })!
  const result = meetingCardPresentation(reference, "会议结束")
  assert.equal(result.label, "视频会议")
  assert.equal(result.badge, "已结束")
  assert.equal(result.detail, "通话时长 02:05")
  const invitation = meetingCardPresentation(
    { ...reference, purpose: "meeting_started" },
    "发起了视频会议。",
  )
  assert.equal(invitation.badge, "会议邀请")
  assert.notEqual(invitation.badge, "进行中")
})

test("meeting cards retain their body while text is not interpreted as a meeting", () => {
  const rtc = {
    session_id: "11111111-1111-4111-8111-111111111111",
    purpose: "session_ended",
    version: 2,
    kind: "meeting",
    media_mode: "video",
    duration_seconds: 125,
  }
  const card = {
    type: "card",
    title: "视频会议",
    description: "会议结束",
    url: `/meetings/${rtc.session_id}`,
    rtc,
  }
  const before = structuredClone(card)
  assert.deepEqual(normalizeDesktopMessageDetails({ body: card }).body, card)
  assert.deepEqual(card, before)
  assert.deepEqual(
    normalizeDesktopMessageDetails({ body: { type: "text", content: card.description, rtc } }).body,
    { type: "text", content: card.description },
  )
})

test("private call cards open calls while meeting cards keep their meeting action", () => {
  const reference = normalizeMeetingReference({
    session_id: "11111111-1111-4111-8111-111111111111",
    purpose: "call_started",
    version: 1,
    kind: "call",
    media_mode: "audio",
  })!
  assert.equal(meetingCardPresentation(reference, "语音通话").action, "打开通话")
  assert.equal(
    meetingCardPresentation({ ...reference, kind: "meeting" }, "语音会议").action,
    "打开会议",
  )
  assert.equal(
    meetingCardPresentation({ ...reference, purpose: "session_ended" }, "语音通话已结束").action,
    "查看记录",
  )
})

test("SDK rich projection preserves document and meeting card metadata", async () => {
  const { richBody } = await import("../src/main/sdk/chat-bodies.ts")
  const document = { type: "card" as const, title: "预算", description: "在线表格", url: "/documents/external/docs/budget", format: "xlsx" as const, source: "native" as const }
  assert.deepEqual(richBody(document), document)
  const rtc = { session_id: "11111111-1111-4111-8111-111111111111", purpose: "meeting_started", version: 1, kind: "meeting", media_mode: "video" }
  const meeting = { type: "card" as const, title: "视频会议", description: "会议邀请", url: `/meetings/${rtc.session_id}`, rtc }
  assert.deepEqual(richBody(meeting as any), meeting)
  assert.equal(richBody({ type: "card", title: "拒绝", description: "", url: "/untrusted/path" }), undefined)
})
