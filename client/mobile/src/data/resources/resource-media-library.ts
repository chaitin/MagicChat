import * as FileSystem from "expo-file-system/legacy";
import * as MediaLibrary from "expo-media-library";
import type { Svg } from "react-native-svg";

import type { ResolvedResource } from "@/core/resource-models";

let sequence = 0;
const extensions = new Map([
  ["image/jpeg", "jpg"],
  ["image/webp", "webp"],
  ["image/avif", "avif"],
  ["image/png", "png"],
  ["image/gif", "gif"],
  ["video/mp4", "mp4"],
  ["video/webm", "webm"],
]);

export class MediaLibraryPermissionError extends Error {
  constructor() {
    super("没有写入相册的权限");
    this.name = "MediaLibraryPermissionError";
  }
}

export async function saveSDKMedia(
  resource: ResolvedResource,
  signal: AbortSignal,
  svg?: Svg | null,
) {
  if (signal.aborted) return;
  const mime = resource.mimeType?.toLowerCase().split(";")[0].trim();
  const vector = mime === "image/svg+xml";
  const ext = vector ? "png" : extensions.get(mime ?? "");
  if (!ext || !resource.uri.startsWith("file:///"))
    throw Error("media_unavailable");

  // This native module defines classes unavailable during Web SSR. Load it only
  // after the platform and local-file checks, when saving on a native device.
  const MediaLibrary = await import("expo-media-library");
  const currentPermission = await MediaLibrary.getPermissionsAsync(true);
  if (signal.aborted) return;
  const permission = currentPermission.granted
    ? currentPermission
    : await MediaLibrary.requestPermissionsAsync(true);

  if (!permission.granted) throw new MediaLibraryPermissionError();
  if (signal.aborted) return;

  // iOS 播放时已经准备了带后缀的本地文件，不再复制整段视频。
  if (!vector && resource.uri.toLowerCase().endsWith("." + ext)) {
    await MediaLibrary.Asset.create(resource.uri);
    return;
  }
  // SDK 缓存可能没有扩展名。只在主动保存时生成临时副本，不使用远端文件名。
  if (!FileSystem.cacheDirectory) throw Error("cache_unavailable");
  const uri =
    FileSystem.cacheDirectory +
    "sdk-media-" +
    Date.now() +
    "-" +
    ++sequence +
    "." +
    ext;
  try {
    if (vector) {
      // 相册不接收 SVG；仅导出已显示的静态头像，不覆盖 SDK 原图。
      if (!svg) throw Error("image_unavailable");
      const png = await new Promise<string>((resolve) =>
        svg.toDataURL(resolve, { width: 512, height: 512 }),
      );
      if (signal.aborted) return;
      if (!png) throw Error("image_unavailable");
      await FileSystem.writeAsStringAsync(uri, png, {
        encoding: FileSystem.EncodingType.Base64,
      });
    } else await FileSystem.copyAsync({ from: resource.uri, to: uri });
    if (!signal.aborted) await MediaLibrary.Asset.create(uri);
  } finally {
    await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
  }
}
