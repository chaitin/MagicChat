export type VideoTileFrame = { left: number; top: number; width: number; height: number };

/** Bounded native tiles: page navigation replaces vertical scrolling. */
export function rtcVideoStage(width: number, height: number, count: number, focused: boolean): VideoTileFrame[] {
  if (count <= 0) return [];
  width = Math.max(1, width);
  height = Math.max(1, height);
  const gap = Math.min(8, width / count / 4, height / count / 4);
  if (focused && count > 1) {
    const people = count - 1;
    if (width > height * 1.2) {
      const rail = Math.min(176, width * 0.24);
      const tileHeight = (height - gap * (people - 1)) / people;
      return [{ left: 0, top: 0, width: width - rail - gap, height },
        ...Array.from({ length: people }, (_, i) => ({ left: width - rail, top: i * (tileHeight + gap), width: rail, height: tileHeight }))];
    }
    const rail = Math.min(128, height * 0.25);
    const tileWidth = (width - gap * (people - 1)) / people;
    return [{ left: 0, top: 0, width, height: height - rail - gap },
      ...Array.from({ length: people }, (_, i) => ({ left: i * (tileWidth + gap), top: height - rail, width: tileWidth, height: rail }))];
  }
  let columns = 1;
  let best = Infinity;
  const targetAspect = width < height && count > 2 ? 1 : 16 / 9;
  for (let candidate = 1; candidate <= Math.min(count, 3); candidate++) {
    const rows = Math.ceil(count / candidate);
    const tileWidth = (width - gap * (candidate - 1)) / candidate;
    const tileHeight = (height - gap * (rows - 1)) / rows;
    const score = Math.abs(Math.log(tileWidth / tileHeight / targetAspect)) + (rows * candidate - count) * 0.12;
    if (score < best) { best = score; columns = candidate; }
  }
  const rows = Math.ceil(count / columns);
  const tileWidth = (width - gap * (columns - 1)) / columns;
  const tileHeight = (height - gap * (rows - 1)) / rows;
  return Array.from({ length: count }, (_, index) => {
    const row = Math.floor(index / columns);
    const rowCount = Math.min(columns, count - row * columns);
    return { left: (width - rowCount * tileWidth - (rowCount - 1) * gap) / 2 + (index % columns) * (tileWidth + gap), top: row * (tileHeight + gap), width: tileWidth, height: tileHeight };
  });
}
