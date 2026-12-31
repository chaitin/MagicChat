import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";
const source = readFileSync(new URL("../src/features/rtc/rtc-provider.tsx", import.meta.url), "utf8");
const code = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX}}).outputText;
for (const platform of ["android", "ios"]) test(`${platform} loads RTC routes when notification native modules are unavailable`, () => {
  const exports: any = {};
  runInNewContext(code, {exports, require(name: string) {
    if (name === "expo-notifications") throw new Error("ExpoPushTokenManager is unavailable");
    if (name === "react") return {createContext: () => ({Provider: "Provider"})};
    if (name === "react-native") return {Platform: {OS: platform}};
    return {};
  }});
  assert.equal(typeof exports.MobileRTCProvider, "function");
  assert.equal(typeof exports.useRTCModuleActions, "function");
});
