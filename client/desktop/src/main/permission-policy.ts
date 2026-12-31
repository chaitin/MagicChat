export function isAllowedMainWindowPermission(
  permission: string,
  isMainWindow: boolean,
  isMainFrame: boolean,
): boolean {
  return ["notifications", "media", "display-capture"].includes(permission) && isMainWindow && isMainFrame
}
