import assert from "node:assert/strict";
import test from "node:test";

import type { ClientMessage } from "../src/core/models.ts";
import { buildImagePreviewGallery } from "../src/features/image-preview/image-preview-gallery.ts";

test("builds an oldest-to-newest gallery from image messages", () => {
  const messages = [
    createMessage("new-image", 30, "new-file"),
    createMessage("text", 20),
    createMessage("old-image", 10, "old-file"),
  ];

  assert.deepEqual(buildImagePreviewGallery(messages), [
    { fileId: "old-file", messageId: "old-image", seq: 10 },
    { fileId: "new-file", messageId: "new-image", seq: 30 },
  ]);
});

test("forwarded rows without IM sequences preserve their record order", () => {
  const gallery = buildImagePreviewGallery([
    { id: "record:0", body: { type: "image", fileId: "first" } },
    {
      id: "record:1",
      body: {
        type: "ui",
        version: 1,
        blocks: [
          {
            type: "image",
            file_id: "second",
            width: 100,
            height: 100,
            alt: "第二张",
          },
        ],
      },
    },
  ]);
  assert.deepEqual(gallery, [
    { fileId: "first", messageId: "record:0", seq: 0 },
    { fileId: "second", messageId: "record:1", seq: 1 },
  ]);
});

function createMessage(id: string, seq: number, fileId?: string) {
  return {
    body: fileId
      ? { fileId, type: "image" as const }
      : { content: "hello", type: "text" as const },
    id,
    seq,
  } as ClientMessage;
}
