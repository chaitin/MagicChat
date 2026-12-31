// Uses the running Office editor's theme API; document bytes and paper colors
// are untouched. The native host checks the frame's origin before running it.
export function documentOfficeThemeScript(theme: "light" | "dark"): string {
  return `(() => {
    const key = "__magicchatOfficeTheme";
    const previous = window[key];
    if (previous?.timer) clearTimeout(previous.timer);
    const state = { theme: ${JSON.stringify(theme)}, timer: null, attempts: 0 };
    window[key] = state;
    function apply() {
      if (window[key] !== state) return;
      const themes = window.Common?.UI?.Themes;
      if (themes?.api && typeof themes.setTheme === "function") {
        themes.setTheme(state.theme === "light" ? "theme-white" : "theme-night");
        return;
      }
      if (++state.attempts < 150) state.timer = setTimeout(apply, 200);
    }
    apply();
    return true;
  })();`;
}
