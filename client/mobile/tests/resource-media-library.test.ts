import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

test("Web resource modules load without evaluating the native media library", async () => {
  const code = ts.transpileModule(
    await readFile(
      new URL(
        "../src/data/resources/resource-media-library.ts",
        import.meta.url,
      ),
      "utf8",
    ),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText;
  const exports: any = {};
  runInNewContext(code, {
    exports,
    require(name: string) {
      if (name.startsWith("@hugeicons/core-free-icons/"))
        return { default: name };
      if (name === "react-native") return { Platform: { OS: "web" } };
      if (name === "expo-file-system/legacy")
        return { copyAsync: () => assert.fail("native file copy used on Web") };
      if (name === "expo-file-system")
        return {
          File: class {
            constructor() {
              throw new Error("native file used on Web");
            }
          },
        };
      throw new Error("Native library evaluated during Web SSR: " + name);
    },
  });
  await assert.rejects(
    exports.saveSDKMedia(
      { uri: "blob:web-image", mimeType: "image/png" },
      new AbortController().signal,
    ),
    /media_unavailable/,
  );
});
