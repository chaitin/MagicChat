import { readFile } from "node:fs/promises";
import type { ImageAsset } from "./docx-converter.js";

export async function loadImageAssets(path?: string) {
  const assets = new Map<string, ImageAsset>();
  if (!path) return assets;
  const files = JSON.parse(await readFile(path, "utf8")) as Record<
    string,
    { path: string; type: ImageAsset["type"]; width: number; height: number }
  >;
  for (const [key, asset] of Object.entries(files))
    assets.set(key, { ...asset, data: await readFile(asset.path) });
  return assets;
}
