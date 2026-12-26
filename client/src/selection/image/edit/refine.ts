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

/**
 * The colour guided filter: the same local linear model over a three-channel guide (OKLab), with
 * a 3x3 covariance per window. It keeps an edge between two colours that any single channel
 * would blur, such as an orange sky over a dark green hill whose distance from a blue seed is
 * about the same.
 */
export function guidedFilterColour(
  guide: [Float32Array, Float32Array, Float32Array],
  p: Float32Array,
  w: number,
  h: number,
  r: number,
  eps: number,
): Float32Array {
  const n = w * h;
  const [g0, g1, g2] = guide;
  const mean = (f: (i: number) => number) =>
    boxMean(
      Float32Array.from({ length: n }, (_, i) => f(i)),
      w,
      h,
      r,
    );
  const m0 = boxMean(g0, w, h, r);
  const m1 = boxMean(g1, w, h, r);
  const m2 = boxMean(g2, w, h, r);
  const mp = boxMean(p, w, h, r);
  const v00 = mean((i) => g0[i] * g0[i]);
  const v01 = mean((i) => g0[i] * g1[i]);
  const v02 = mean((i) => g0[i] * g2[i]);
  const v11 = mean((i) => g1[i] * g1[i]);
  const v12 = mean((i) => g1[i] * g2[i]);
  const v22 = mean((i) => g2[i] * g2[i]);
  const c0 = mean((i) => g0[i] * p[i]);
  const c1 = mean((i) => g1[i] * p[i]);
  const c2 = mean((i) => g2[i] * p[i]);
  /* a = (Sigma + eps U)^-1 cov(I, p), b = mean(p) - a . mean(I); written over the inputs. */
  const a0 = c0;
  const a1 = c1;
  const a2 = c2;
  const b = mp;
  for (let i = 0; i < n; i++) {
    const s00 = v00[i] - m0[i] * m0[i] + eps;
    const s01 = v01[i] - m0[i] * m1[i];
    const s02 = v02[i] - m0[i] * m2[i];
    const s11 = v11[i] - m1[i] * m1[i] + eps;
    const s12 = v12[i] - m1[i] * m2[i];
    const s22 = v22[i] - m2[i] * m2[i] + eps;
    const k0 = c0[i] - m0[i] * mp[i];
    const k1 = c1[i] - m1[i] * mp[i];
    const k2 = c2[i] - m2[i] * mp[i];
    const i00 = s11 * s22 - s12 * s12;
    const i01 = s02 * s12 - s01 * s22;
    const i02 = s01 * s12 - s02 * s11;
    const i11 = s00 * s22 - s02 * s02;
    const i12 = s01 * s02 - s00 * s12;
    const i22 = s00 * s11 - s01 * s01;
    const det = s00 * i00 + s01 * i01 + s02 * i02;
    const x0 = (i00 * k0 + i01 * k1 + i02 * k2) / det;
    const x1 = (i01 * k0 + i11 * k1 + i12 * k2) / det;
    const x2 = (i02 * k0 + i12 * k1 + i22 * k2) / det;
    a0[i] = x0;
    a1[i] = x1;
    a2[i] = x2;
    b[i] = mp[i] - x0 * m0[i] - x1 * m1[i] - x2 * m2[i];
  }
  const ma0 = boxMean(a0, w, h, r);
  const ma1 = boxMean(a1, w, h, r);
  const ma2 = boxMean(a2, w, h, r);
  const mb = boxMean(b, w, h, r);
  const q = mb;
  for (let i = 0; i < n; i++) {
    q[i] = Math.max(0, Math.min(1, ma0[i] * g0[i] + ma1[i] * g1[i] + ma2[i] * g2[i] + mb[i]));
  }
  return q;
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

/** Above this many pixels around the mask the colour filter's ~20 float planes cost too much. */
export const COLOUR_GUIDE_MAX = 2_000_000;

/**
 * The refined alpha (0..255 a pixel) of a hard mask seeded at `seed` on `rgba`. Only the mask's
 * box grown by the filter's reach is filtered; nothing outside it can change.
 */
export function refineMask(
  mask: Uint8Array,
  rgba: ArrayLike<number>,
  w: number,
  h: number,
  seed: [number, number, number],
  options: RefineOptions = {},
): Uint8ClampedArray {
  const r = options.radius ?? defaultRadius(w, h);
  const eps = options.eps ?? 1e-4;
  const cleaned = cleanMask(mask, w, h, options.clean ?? 1);
  const out = new Uint8ClampedArray(w * h);
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (cleaned[y * w + x]) {
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
      }
    }
  }
  if (x1 < 0) {
    return out;
  }
  const reach = 2 * r + 1;
  x0 = Math.max(0, x0 - reach);
  y0 = Math.max(0, y0 - reach);
  x1 = Math.min(w - 1, x1 + reach);
  y1 = Math.min(h - 1, y1 + reach);
  const bw = x1 - x0 + 1;
  const bh = y1 - y0 + 1;
  const n = bw * bh;
  const p = new Float32Array(n);
  const sub = new Uint8ClampedArray(n * 4);
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const i = (y0 + y) * w + x0 + x;
      p[y * bw + x] = cleaned[i];
      for (let c = 0; c < 4; c++) {
        sub[(y * bw + x) * 4 + c] = rgba[i * 4 + c];
      }
    }
  }
  let q: Float32Array;
  if (n <= COLOUR_GUIDE_MAX) {
    const planes: [Float32Array, Float32Array, Float32Array] = [
      new Float32Array(n),
      new Float32Array(n),
      new Float32Array(n),
    ];
    const lab = new Float64Array(3);
    for (let i = 0; i < n; i++) {
      labInto(sub[i * 4], sub[i * 4 + 1], sub[i * 4 + 2], lab);
      planes[0][i] = lab[0];
      planes[1][i] = lab[1];
      planes[2][i] = lab[2];
    }
    q = guidedFilterColour(planes, p, bw, bh, r, eps);
  } else {
    q = guidedFilter(seedDistanceGuide(sub, bw, bh, seed), p, bw, bh, r, eps);
  }
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      out[(y0 + y) * w + x0 + x] = Math.round(q[y * bw + x] * 255);
    }
  }
  return out;
}
