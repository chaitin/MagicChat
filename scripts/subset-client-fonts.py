#!/usr/bin/env python3
"""Generate UI fonts and on-demand Unicode shards without changing glyphs.

Requires fonttools[woff]==4.69.1. Run from any directory after changing UI text.
Generated assets are checked in; the normal web build needs no Python packages.
"""
from pathlib import Path
from io import BytesIO
from concurrent.futures import ProcessPoolExecutor

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.pens.recordingPen import DecomposingRecordingPen

ROOT = Path(__file__).resolve().parents[1]
ORIGINAL_FONTS = ROOT / "assets" / "fonts" / "misans"
FONTS = ORIGINAL_FONTS / "subsets"
SCAN = [ROOT / "client" / "web" / "src", ROOT / "client" / "desktop" / "src" / "renderer"]
CSS = ORIGINAL_FONTS / "subsets.css"


def ranges(points):
    groups = []
    for point in sorted(points):
        if groups and groups[-1][1] + 1 == point:
            groups[-1][1] = point
        else:
            groups.append([point, point])
    return ",".join(
        f"U+{first:X}" if first == last else f"U+{first:X}-{last:X}"
        for first, last in groups
    )


def face(filename, weight, points):
    return (
        '@font-face {\n  font-family: "MiSans";\n'
        f'  src: url("./subsets/{filename}") format("woff2");\n'
        f'  font-style: normal;\n  font-weight: {weight};\n'
        f'  font-display: swap;\n  unicode-range: {ranges(points)};\n}}\n'
    )


def generate_style(args):
    style, weight, characters = args
    original_path = ORIGINAL_FONTS / f"MiSans-{style}.woff2"
    original = TTFont(original_path, recalcTimestamp=False)
    coverage = set(original.getBestCmap())
    common = coverage & characters
    remaining = sorted(coverage - common)
    groups = [("UI", common)] + [
        (f"u{points[0]:05x}", set(points))
        for offset in range(0, len(remaining), 512)
        if (points := remaining[offset:offset + 512])
    ]
    # Decode the source once. Reopening WOFF2 for every shard needlessly repeats
    # full-font Brotli decompression and dominates generation time.
    decoded = BytesIO()
    original.flavor = None
    original.save(decoded)
    source_bytes = decoded.getvalue()
    source_map = original.getBestCmap()
    source_glyphs = original.getGlyphSet()
    css = []
    combined = set()
    total_bytes = 0
    largest = 0
    for suffix, points in groups:
        output = FONTS / f"MiSans-{style}-{suffix}.woff2"
        font = TTFont(BytesIO(source_bytes), recalcTimestamp=False)
        options = subset.Options()
        options.name_IDs = ["*"]
        options.layout_features = ["*"]
        sub = subset.Subsetter(options=options)
        sub.populate(unicodes=points)
        sub.subset(font)
        font.flavor = "woff2"
        font.save(output)
        generated = TTFont(output, recalcTimestamp=False)
        generated_map = generated.getBestCmap()
        assert set(generated_map) == points
        assert not combined & points
        combined.update(points)
        generated_glyphs = generated.getGlyphSet()
        for point in sorted(points):
            drawings = []
            for glyphs, cmap in ((source_glyphs, source_map), (generated_glyphs, generated_map)):
                pen = DecomposingRecordingPen(glyphs)
                glyphs[cmap[point]].draw(pen)
                drawings.append(pen.value)
            assert drawings[0] == drawings[1], f"Glyph changed: U+{point:04X}"
        size = output.stat().st_size
        total_bytes += size
        if suffix != "UI": largest = max(largest, size)
        css.append(face(output.name, weight, points))
    assert combined == coverage
    print(f"{style}: {len(common)} UI characters; {len(groups)-1} fallback shards; largest {largest} bytes; {len(coverage)} unchanged glyphs verified", flush=True)
    return css


def main():
    characters = set(range(0x20, 0x250))
    for root in SCAN:
        for path in sorted(root.rglob("*")):
            if path.suffix in (".ts", ".tsx", ".html") and ".test." not in path.name:
                characters.update(map(ord, path.read_text()))
    FONTS.mkdir(parents=True, exist_ok=True)
    for path in FONTS.glob("MiSans-*-u*.woff2"):
        path.unlink()
    css = ["/* Generated font subsets: complete original coverage and unchanged outlines. */\n"]
    with ProcessPoolExecutor(max_workers=3) as pool:
        for faces in pool.map(generate_style, [(style, weight, characters) for style, weight in [("Regular", "400"), ("Medium", "500"), ("Demibold", "600 800")]]):
            css.extend(faces)
    CSS.write_text("\n".join(css))


if __name__ == "__main__":
    main()
