// Presentation defaults belong to the applications, not the IM SDK contract.
export const uiLayout = {
  maxWidth: 420,
  minItemWidth: 112,
  padding: { cozy: 20, compact: 14 },
  iconSize: 32,
  minTarget: 44,
} as const;

// Option emphasis is independent of selection. All clients share the same
// contrast-aware palette; uncolored, unchecked options use their app's neutral surface.
const choiceColors = {
  light: {
    green: ["#166534", "#f0fdf4", "#dcfce7", "#bbf7d0", "#15803d", "#ffffff"],
    blue: ["#1e40af", "#eff6ff", "#dbeafe", "#bfdbfe", "#2563eb", "#ffffff"],
    purple: ["#6b21a8", "#faf5ff", "#f3e8ff", "#e9d5ff", "#9333ea", "#ffffff"],
    amber: ["#92400e", "#fffbeb", "#fef3c7", "#fde68a", "#b45309", "#ffffff"],
    red: ["#991b1b", "#fef2f2", "#fee2e2", "#fecaca", "#dc2626", "#ffffff"],
    neutral: ["#374151", "#f9fafb", "#e5e7eb", "#d1d5db", "#4b5563", "#ffffff"],
  },
  dark: {
    green: ["#d6ecdf", "#285843", "#306c50", "#47775e", "#99cdb0", "#14281d"],
    blue: ["#dbe6f8", "#354e75", "#3e5e8a", "#5b78a0", "#aac3eb", "#192639"],
    purple: ["#e9ddf4", "#594371", "#6a5085", "#806497", "#ceb7e6", "#291d35"],
    amber: ["#f2e4cc", "#655033", "#755c3a", "#8b7049", "#d8c095", "#302513"],
    red: ["#f3dfe4", "#633c45", "#764650", "#93616c", "#deb2bd", "#341e25"],
    neutral: ["#e6e9ef", "#444b56", "#515b69", "#6b7686", "#bdc9d8", "#20262e"],
  },
} as const;

export function uiChoicePalette(
  color: keyof typeof choiceColors.light,
  dark = false,
) {
  const [ink, soft, selected, line, solid, onSolid] =
    choiceColors[dark ? "dark" : "light"][color];
  return { ink, soft, selected, line, solid, onSolid };
}

export const uiChoiceSurfaces = {
  light: {
    card: "#ffffff",
    cardBorder: "#e5e7eb",
    option: "#f5f6f7",
    border: "#d1d5db",
    text: "#1f2937",
    disabled: "#f3f4f6",
    disabledText: "#606875",
  },
  dark: {
    card: "#202020",
    cardBorder: "#383838",
    option: "#303030",
    border: "#505050",
    text: "#f5f5f5",
    disabled: "#292929",
    disabledText: "#a3a3a3",
  },
} as const;

export function uiChoiceWebColors(color: keyof typeof choiceColors.light) {
  return Object.fromEntries(
    [false, true].flatMap((dark) =>
      Object.entries(uiChoicePalette(color, dark)).map(([key, value]) => [
        `--choice-${key}-${dark ? "dark" : "light"}`,
        value,
      ]),
    ),
  );
}
