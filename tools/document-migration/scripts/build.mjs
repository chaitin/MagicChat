import { rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Build the offline converter and the migration package/staging command.
const root = new URL("../", import.meta.url);
await rm(new URL("dist/", root), { recursive: true, force: true });
const result = spawnSync(process.execPath, [fileURLToPath(new URL("node_modules/typescript/bin/tsc", root)), "-p", "tsconfig.json"], { cwd: fileURLToPath(root), stdio: "inherit" });
process.exitCode = result.status ?? 1;
