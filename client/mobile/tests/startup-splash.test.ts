import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "..");

test("冷启动只装配 SDK，字体和会话就绪后根据路径结束原生启动屏", async () => {
  const layout = await readFile(path.join(root, "src/app/_layout.tsx"), "utf8");
  assert.match(layout, /!sdk \|\| !fontsReady\) return null/);
  assert.match(layout, /pathname !== "\/"[\s\S]*?SplashScreen\.hideAsync/);
  assert.doesNotMatch(
    layout,
    /NativeSplashController|auth-provider|name="init"/,
  );
});

test("原生启动屏沿用亮暗主题和品牌图", async () => {
  const [colors, appConfig] = await Promise.all([
    readFile(path.join(root, "src/xgui/theme/colors.ts"), "utf8"),
    readFile(path.join(root, "app.json"), "utf8"),
  ]);
  const splash = JSON.parse(appConfig).expo.plugins.find(
    (plugin: unknown) =>
      Array.isArray(plugin) && plugin[0] === "expo-splash-screen",
  )[1];

  assert.equal(splash.image, "./assets/images/splash-logo.png");
  assert.equal(splash.dark.image, "./assets/images/splash-logo-dark.png");
  assert.equal(splash.imageWidth, 56);
  assert.match(colors, new RegExp(`background0: "${splash.backgroundColor}"`));
  assert.match(
    colors,
    new RegExp(`background0: "${splash.dark.backgroundColor}"`),
  );
});
