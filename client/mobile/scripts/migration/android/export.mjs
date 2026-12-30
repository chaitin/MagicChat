import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { withFixture } from "../fixture.mjs"
import { mockService } from "../mock-service.mjs"
import { preflight } from "../preflight.mjs"

// 只有 01 包含旧库和缓存；02/03 只有校验清单与独立模拟服务的答案。
const output = process.argv[2]
if (!output || process.argv.length !== 3) throw Error("需要构建暂存目录")
await withFixture((source) => {
  const { accounts, candidates, report } = preflight(source)
  const checks = []
  function save(file, bytes) {
    const target = join(output, "seed", file)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, bytes, { flag: "wx" })
    checks.push(createHash("sha256").update(bytes).digest("hex") + " " + file)
  }
  save("magicchat-messages-v1.db", readFileSync(source.database))
  save("accounts.json", source.accountIndex)
  save("resources.json", JSON.stringify(source.cacheIndex))
  for (const [file, bytes] of Object.entries(source.files)) save(file, bytes)
  writeFileSync(join(output, "checks.txt"), checks.join("\n") + "\n", { flag: "wx" })
  const profiles = accounts.map((account) => {
    const { target, serverKey, userId } = account
    const service = mockService(target)
    const key = createHash("sha256")
      .update([target.serverId, target.serverUrl + "/api/client", target.userId].join("\n"))
      .digest("hex")
    const files = candidates.filter((item) => item.account === account).map(({ messages, sizeBytes }) => {
      const { fileId } = messages[0].file
      return { fileId, sizeBytes, available: service.available(fileId, source.now) }
    })
    return { key, serverKey, userId, state: service.state, records: service.records, files }
  })
  writeFileSync(join(output, "service.json"), JSON.stringify({ profiles, report }), { flag: "wx" })
})
