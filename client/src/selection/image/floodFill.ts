/**
 * The magic wand: a 4-connected fill from one pixel, judged in OKLab. A pixel joins when it is
 * near the seed's colour, or when it is a small step from the region pixel next to it and still
 * within a wider reach of the seed. The step rule follows a smooth gradient (a sky going from
 * blue to orange) that a seed-only rule cuts in half, and a hard edge still stops it.
 */
import { labInto } from './colour';

/** The slider's scale (0..255); the top of it takes everything. */
export const MAX_TOLERANCE = 255;
export const DEFAULT_TOLERANCE = 32;

/** OKLab distance at the top of the slider's useful range. */
const SEED_REACH = 0.6;
/** A neighbour step may be this share of the seed distance... */
const STEP_SHARE = 0.25;
/** ...while the pixel stays within this many seed distances. */
const FAR_SHARE = 6;

/** The OKLab distances the wand uses at slider value `tolerance`. */
export function wandThresholds(tolerance: number) {
  const t = Math.max(0, Math.min(MAX_TOLERANCE, Math.round(tolerance)));
  const seed = t >= MAX_TOLERANCE ? Infinity : (SEED_REACH * t) / MAX_TOLERANCE;
  return { seed, step: seed * STEP_SHARE, far: seed * FAR_SHARE };
}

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
  const { seed: tSeed, step: tStep, far: tFar } = wandThresholds(tolerance);
  if (tSeed === Infinity) {
    return mask.fill(1);
  }
  const lab = (i: number, out: Float64Array) => {
    const p = i * 4;
    labInto(rgba[p], rgba[p + 1], rgba[p + 2], out);
  };
  const s0 = new Float64Array(3);
  lab(sy * w + sx, s0);
  const here = new Float64Array(3);
  const there = new Float64Array(3);
  const dist = (a: Float64Array, b: Float64Array) =>
    Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;
  const start = sy * w + sx;
  mask[start] = 1;
  queue[tail++] = start;
  while (head < tail) {
    const i = queue[head++];
    lab(i, here);
    const x = i % w;
    for (let k = 0; k < 4; k++) {
      let j: number;
      if (k === 0) {
        j = x > 0 ? i - 1 : -1;
      } else if (k === 1) {
        j = x < w - 1 ? i + 1 : -1;
      } else if (k === 2) {
        j = i >= w ? i - w : -1;
      } else {
        j = i + w < w * h ? i + w : -1;
      }
      if (j < 0 || mask[j]) {
        continue;
      }
      lab(j, there);
      const fromSeed = dist(there, s0);
      if (fromSeed <= tSeed || (fromSeed <= tFar && dist(there, here) <= tStep)) {
        mask[j] = 1;
        queue[tail++] = j;
      }
    }
  }
  return mask;
}
