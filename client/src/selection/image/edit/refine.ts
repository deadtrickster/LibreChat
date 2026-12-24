/**
 * A hard wand mask turned into a soft alpha that follows the picture: a morphological close
 * (fills pinholes) and open (drops speckle), then a guided filter (He, Sun, Tang 2010) with the
 * picture as the guide, which feathers the edge only where the picture has none.
 */
import { labInto } from '../colour';

/** Mean over a (2r+1)^2 window clamped to the picture, in O(n) by running sums. */
export function boxMean(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let x = 0; x <= Math.min(r, w - 1); x++) {
      sum += src[row + x];
    }
    for (let x = 0; x < w; x++) {
      const lo = Math.max(0, x - r);
      const hi = Math.min(w - 1, x + r);
      tmp[row + x] = sum / (hi - lo + 1);
      if (x + r + 1 < w) {
        sum += src[row + x + r + 1];
      }
      if (x - r >= 0) {
        sum -= src[row + x - r];
      }
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = 0; y <= Math.min(r, h - 1); y++) {
      sum += tmp[y * w + x];
    }
    for (let y = 0; y < h; y++) {
      const lo = Math.max(0, y - r);
      const hi = Math.min(h - 1, y + r);
      out[y * w + x] = sum / (hi - lo + 1);
      if (y + r + 1 < h) {
        sum += tmp[(y + r + 1) * w + x];
      }
      if (y - r >= 0) {
        sum -= tmp[(y - r) * w + x];
      }
    }
  }
  return out;
}

const toFloat = (mask: ArrayLike<number>) => Float32Array.from(mask as ArrayLike<number>);

/** Square dilation: set where any pixel of the window is set. */
export function dilate(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const mean = boxMean(toFloat(mask), w, h, r);
  return Uint8Array.from(mean, (v) => (v > 1e-6 ? 1 : 0));
}

/** Square erosion: set where every pixel of the window (inside the picture) is set. */
export function erode(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const mean = boxMean(toFloat(mask), w, h, r);
  return Uint8Array.from(mean, (v) => (v > 1 - 1e-6 ? 1 : 0));
}

/** Close then open: pinholes up to 2r+1 wide filled, islands up to that size dropped. */
export function cleanMask(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r <= 0) {
    return mask;
  }
  const closed = erode(dilate(mask, w, h, r), w, h, r);
  return dilate(erode(closed, w, h, r), w, h, r);
}

/**
 * The grey guided filter. `guide` and `p` in 0..1; the output is p smoothed except across edges
 * of the guide, as a local linear model q = a * I + b per window.
 */
export function guidedFilter(
  guide: Float32Array,
  p: Float32Array,
  w: number,
  h: number,
  r: number,
  eps: number,
): Float32Array {
  const n = w * h;
  const ip = new Float32Array(n);
  const ii = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    ip[i] = guide[i] * p[i];
    ii[i] = guide[i] * guide[i];
  }
  const meanI = boxMean(guide, w, h, r);
  const meanP = boxMean(p, w, h, r);
  const corrIp = boxMean(ip, w, h, r);
  const corrI = boxMean(ii, w, h, r);
  const a = ip;
  const b = ii;
  for (let i = 0; i < n; i++) {
    const varI = corrI[i] - meanI[i] * meanI[i];
    const cov = corrIp[i] - meanI[i] * meanP[i];
    a[i] = cov / (varI + eps);
    b[i] = meanP[i] - a[i] * meanI[i];
  }
  const meanA = boxMean(a, w, h, r);
  const meanB = boxMean(b, w, h, r);
  const q = meanA;
  for (let i = 0; i < n; i++) {
    q[i] = Math.max(0, Math.min(1, meanA[i] * guide[i] + meanB[i]));
  }
  return q;
}

/**
 * The guide for one region: each pixel's OKLab distance from the seed colour, scaled to 0..1.
 * It is a single channel that still sees a hue edge between two colours of equal lightness,
 * which plain luminance would miss.
 */
export function seedDistanceGuide(
  rgba: ArrayLike<number>,
  w: number,
  h: number,
  seed: [number, number, number],
): Float32Array {
  const n = w * h;
  const out = new Float32Array(n);
  const s = new Float64Array(3);
  labInto(seed[0], seed[1], seed[2], s);
  const c = new Float64Array(3);
  for (let i = 0; i < n; i++) {
    labInto(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2], c);
    out[i] = Math.min(1, Math.hypot(c[0] - s[0], c[1] - s[1], c[2] - s[2]));
  }
  return out;
}

export interface RefineOptions {
  /** Morphology radius in pixels; 0 skips it. */
  clean?: number;
  /** Guided filter radius in pixels. */
  radius?: number;
  eps?: number;
}

/** A radius that scales with the picture: about 1/256 of its short side, 2 to 8 pixels. */
export const defaultRadius = (w: number, h: number) =>
  Math.max(2, Math.min(8, Math.round(Math.min(w, h) / 256)));

/** The refined alpha (0..255 a pixel) of a hard mask seeded at `seed` on `rgba`. */
export function refineMask(
  mask: Uint8Array,
  rgba: ArrayLike<number>,
  w: number,
  h: number,
  seed: [number, number, number],
  options: RefineOptions = {},
): Uint8ClampedArray {
  const r = options.radius ?? defaultRadius(w, h);
  const cleaned = cleanMask(mask, w, h, options.clean ?? 1);
  const guide = seedDistanceGuide(rgba, w, h, seed);
  const q = guidedFilter(guide, toFloat(cleaned), w, h, r, options.eps ?? 1e-4);
  return Uint8ClampedArray.from(q, (v) => Math.round(v * 255));
}
