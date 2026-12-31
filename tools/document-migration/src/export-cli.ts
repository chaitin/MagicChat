import { readFile, writeFile } from "node:fs/promises";
import { extname } from "node:path";
import { exportSnapshot } from "./snapshot-export.js";
import { loadImageAssets } from "./image-assets.js";

const [input, output, assetPath] = process.argv.slice(2);
if (!input || !output)
  throw new Error(
    "Usage: node dist/export-cli.js source.json output.md|output.docx [assets.json]",
  );
const result = await exportSnapshot(
  JSON.parse(await readFile(input, "utf8")),
  await loadImageAssets(assetPath),
);
const extension = result.format === "markdown" ? ".md" : ".docx";
if (extname(output).toLowerCase() !== extension)
  throw new Error(`Output path must end in ${extension}`);
await writeFile(output, result.data, { mode: 0o600 });
process.stdout.write(
  JSON.stringify({ format: result.format, report: result.report }),
);
