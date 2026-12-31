import assert from "node:assert/strict"
import { DatabaseSync } from "node:sqlite"
import { readFileSync, readdirSync } from "node:fs"
import test from "node:test"

// The active desktop host uses the SDK account database and its search projection.
test("SDK desktop cache indexes complete UI text and link targets, excludes private answers, and updates revoked rows", () => {
  const db = new DatabaseSync(":memory:")
  try {
    const root = new URL("../../sdk/core/src/store/migrations/", import.meta.url)
    for (const name of readdirSync(root)
      .filter((n) => n.endsWith(".sql"))
      .sort())
      db.exec(readFileSync(new URL(name, root), "utf8"))
    const body = {
      type: "ui",
      version: 1,
      blocks: [
        { type: "text", text: "正文".repeat(300) + "tailneedle" },
        {
          type: "row",
          items: [
            { type: "button", title: "入口", url: "https://example.com/urlneedle" },
            {
              type: "choice",
              title: "问题",
              selection: "single",
              options: [
                { id: "secretid", label: "labelneedle" },
                { id: "b", label: "B" },
              ],
            },
          ],
        },
      ],
    }
    const stored = {
      body,
      summary: "截断摘要",
      choice: { my_option_ids: ["secretid"], secret: "privateanswer" },
    }
    db.prepare(
      "INSERT INTO messages(id,conversation_id,seq,sender_type,data,created) VALUES(?,?,1,'app',?,0)",
    ).run(Buffer.alloc(16, 1), Buffer.alloc(16, 2), JSON.stringify(stored))
    const find = (word: string) =>
      db.prepare("SELECT local_id FROM messages WHERE search_text LIKE ?").all("%" + word + "%")
    for (const word of ["tailneedle", "urlneedle", "labelneedle"])
      assert.equal(find(word).length, 1, word)
    for (const word of ["secretid", "privateanswer"]) assert.equal(find(word).length, 0, word)
    const bundle = {
      ...stored,
      body: {
        type: "forward_bundle",
        item_count: 1,
        items: [{ body, sender_name: "App", summary: "摘要" }],
      },
    }
    db.prepare("UPDATE messages SET data=?").run(JSON.stringify(bundle))
    assert.equal(find("tailneedle").length, 1)
    db.exec("UPDATE messages SET revoked=1")
    assert.equal(find("tailneedle").length, 0)
  } finally {
    db.close()
  }
})
