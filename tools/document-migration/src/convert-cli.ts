import { readFile, writeFile } from "node:fs/promises";
import {
  convertRichDocument,
  decodeRichState,
  inspectRichDocument,
} from "./docx-converter.js";
import { loadImageAssets } from "./image-assets.js";

const [action, input, output, assetPath] = process.argv.slice(2);
if (!input || !["inspect", "convert"].includes(action ?? ""))
  throw new Error(
    "Usage: node dist/convert-cli.js inspect|convert input.ydoc [output.docx] [assets.json]",
  );
const root = decodeRichState(await readFile(input));
if (action === "inspect")
  process.stdout.write(
    JSON.stringify({ document: root, report: inspectRichDocument(root) }),
  );
else {
  if (!output) throw new Error("Output DOCX path required");
  const assets = await loadImageAssets(assetPath);
  const result = await convertRichDocument(root, assets);
  await writeFile(output, result.data);
  process.stdout.write(JSON.stringify(result.report));
}
