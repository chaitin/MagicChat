// Faults are injected only inside a disposable test subprocess. Production CLI
// has no fault switches; importing it below runs its normal command path.
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";

const fault = process.env.MIGRATION_TEST_FAULT;
const originalWrite = fs.writeFile.bind(fs);
fs.writeFile = async (path, ...args) => {
  if (String(path).includes("/content/") && fault === "export-enospc") {
    // Leave partial bytes just as a disk filling during a write would.
    await originalWrite(path, "partial", args[1]);
    throw Object.assign(new Error("injected ENOSPC"), { code: "ENOSPC" });
  }
  const result = await originalWrite(path, ...args);
  if (String(path).includes("/content/") && fault === "export-kill") process.kill(process.pid, "SIGKILL");
  return result;
};
const originalOpen = fs.open.bind(fs);
fs.open = async (path, ...args) => {
  const handle = await originalOpen(path, ...args);
  if (String(path).includes("/registry.json.") && fault?.startsWith("registry-enospc")) {
    const write = handle.writeFile.bind(handle);
    handle.writeFile = async (data, ...rest) => {
      const registry = JSON.parse(String(data));
      const fail = fault === "registry-enospc"
        ? Object.keys(registry.resources).length > 0
        : fault === "registry-enospc-content"
          ? Object.values(registry.resources).some(r => r.content_sha256)
          : fault === "registry-enospc-grants" && Object.keys(registry.grants ?? {}).length > 0;
      if (fail) {
        await write("partial");
        throw Object.assign(new Error("injected ENOSPC"), { code: "ENOSPC" });
      }
      return write(data, ...rest);
    };
  }
  return handle;
};
if (fault === "timeout") {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  AbortSignal.timeout = () => timeout(100);
}
syncBuiltinESMExports();
await import("../src/migrate-cli.ts");
