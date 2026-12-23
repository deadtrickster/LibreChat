/**
 * The magic wand: a 4-connected flood fill from one pixel over every neighbour whose colour is
 * within `tolerance` of the seed's, judged per channel (alpha ignored). Scanline spans keep the
 * stack small on large flat areas like a sky.
 */

/** Largest per-channel difference the wand's slider allows (0..255). */
export const MAX_TOLERANCE = 255;
export const DEFAULT_TOLERANCE = 32;

export function floodFill(
  rgba: ArrayLike<number>,
  w: number,
  h: number,
  seedX: number,
  seedY: number,
  tolerance: number,
): Uint8Array {
  const mask = new Uint8Array(w * h);
  const sx = Math.floor(seedX);
  const sy = Math.floor(seedY);
  if (sx < 0 || sy < 0 || sx >= w || sy >= h) {
    return mask;
  }
  const t = Math.max(0, Math.min(MAX_TOLERANCE, Math.round(tolerance)));
  const s = (sy * w + sx) * 4;
  const r0 = rgba[s];
  const g0 = rgba[s + 1];
  const b0 = rgba[s + 2];
  const near = (i: number) => {
    const p = i * 4;
    return (
      Math.abs(rgba[p] - r0) <= t &&
      Math.abs(rgba[p + 1] - g0) <= t &&
      Math.abs(rgba[p + 2] - b0) <= t
    );
  };
  const stack: number[] = [sx, sy];
  while (stack.length > 0) {
    const y = stack.pop() as number;
    let x = stack.pop() as number;
    const row = y * w;
    if (mask[row + x] || !near(row + x)) {
      continue;
    }
    while (x > 0 && !mask[row + x - 1] && near(row + x - 1)) {
      x--;
    }
    let upOpen = false;
    let downOpen = false;
    for (; x < w && !mask[row + x] && near(row + x); x++) {
      mask[row + x] = 1;
      if (y > 0) {
        const up = row - w + x;
        const fill = !mask[up] && near(up);
        if (fill && !upOpen) {
          stack.push(x, y - 1);
        }
        upOpen = fill;
      }
      if (y < h - 1) {
        const down = row + w + x;
        const fill = !mask[down] && near(down);
        if (fill && !downOpen) {
          stack.push(x, y + 1);
        }
        downOpen = fill;
      }
    }
  }
  return mask;
}
