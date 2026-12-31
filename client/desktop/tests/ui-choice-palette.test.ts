import assert from "node:assert/strict"
import test from "node:test"
import { uiChoicePalette, uiChoiceSurfaces } from "../../shared/ui-message.ts"

function luminance(hex: string) {
  const rgb = hex
    .slice(1)
    .match(/../g)!
    .map((part) => parseInt(part, 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722
}
function contrast(a: string, b: string) {
  const x = luminance(a),
    y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}
test("choice labels and selected marks stay readable in both themes for every color", () => {
  for (const p of Object.values(uiChoiceSurfaces)) {
    assert.ok(
      Object.values(p).every((v) => /^#[0-9a-f]{6}$/.test(v)),
      "choice surfaces are opaque",
    )
    assert.ok(contrast(p.text, p.option) >= 4.5, "neutral option contrast")
    assert.ok(contrast(p.disabledText, p.disabled) >= 4.5, "disabled label contrast")
  }
  for (const color of ["green", "blue", "purple", "amber", "red", "neutral"] as const) {
    for (const dark of [false, true]) {
      const p = uiChoicePalette(color, dark)
      assert.ok(contrast(p.ink, p.soft) >= 4.5, `${color}/${dark}: highlighted label`)
      assert.ok(contrast(p.ink, p.selected) >= 4.5, `${color}/${dark}: selected label`)
      assert.ok(contrast(p.onSolid, p.solid) >= 3, `${color}/${dark}: selected mark`)
      assert.ok(contrast(p.solid, p.selected) >= 3, `${color}/${dark}: selected outline`)
    }
  }
})
