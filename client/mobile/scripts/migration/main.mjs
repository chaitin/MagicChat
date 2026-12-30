import { withFixture } from "./fixture.mjs"
import { preflight } from "./preflight.mjs"

// 无外部路径、账号或网络入口。即使拼错命令，也不能默认为真实预检。
const [mode, ...extra] = process.argv.slice(2)
if (extra.length || !["preflight", "rehearse"].includes(mode)) {
  console.error("仅支持内置合成样本，不接受其他参数。")
  process.exitCode = 2
} else {
  try {
    const result =
      mode === "preflight"
        ? await withFixture((source) => ({ 预检: preflight(source).report }))
        : await (await import("./rehearsal.mjs")).rehearse()
    console.log(JSON.stringify({ 数据来源: "合成样本", 旧数据未变: true, ...result }, null, 2))
  } catch (error) {
    if (["ENOENT", "ERR_MODULE_NOT_FOUND"].includes(error.code))
      console.error("缺少本地构建产物，请先在 client/sdk 运行 npm run build。")
    else console.error("预检或演练未通过，已停止。")
    process.exitCode = 1
  }
}
