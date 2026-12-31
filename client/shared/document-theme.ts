export type DocumentTheme = "light" | "dark" | "system";

// Runs only in the MagicChat workspace, never in the external document frame.
// Storage events update the web theme provider without reloading an editor.
export function documentWorkspaceThemeScript(
  theme: DocumentTheme,
  serverUrl?: string,
): string {
  return `(() => {
    const serverUrl = ${JSON.stringify(serverUrl ?? null)};
    if (serverUrl) {
      const server = new URL(serverUrl);
      const local = ["localhost", "127.0.0.1"].includes(server.hostname);
      if (location.origin !== server.origin && !(local && location.protocol === "http:" && location.hostname === server.hostname)) return true;
      if (!/^\\/documents(?:\\/|$)/.test(location.pathname) && !/^\\/projects\\/[0-9a-f-]+\\/documents$/.test(location.pathname)) return true;
    }
    const theme = ${JSON.stringify(theme)};
    const oldValue = window.localStorage.getItem("theme");
    window.localStorage.setItem("theme", theme);
    const root = document.documentElement;
    const resolved = theme === "system" ? (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : theme;
    if (root) {
      root.classList.remove("light", "dark");
      root.classList.add(resolved);
      root.style.colorScheme = resolved;
    }
    window.dispatchEvent(new window.StorageEvent("storage", { key: "theme", oldValue, newValue: theme, storageArea: window.localStorage }));
    return true;
  })();`;
}
