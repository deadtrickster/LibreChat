/**
 * Recolour that keeps the shading. In OKLCH every pixel keeps its own lightness (or moves it by
 * one offset for the whole region), takes the target's hue, and keeps half of its chroma relative to
 * the region's mean, so gradients, highlights and texture survive. The soft alpha blends the edge.
 */
import { labInto, lchToRgb } from '../colour';

export type Lightness = 'keep' | 'match';

export interface RecolourOptions {
  target: [number, number, number];
  /** `keep`: each pixel's own L. `match`: L shifted so the region's mean meets the target's. */
  lightness: Lightness;
}

/** Below this mean chroma a region counts as grey: hue and chroma are set, not shifted. */
const GREY = 0.03;
const MAX_CHROMA = 0.37;
/** How much of each pixel's own chroma survives: half, so a dull patch still takes the colour. */
const KEEP_CHROMA = 0.5;

/** A new RGBA buffer: `rgba` recoloured where `alpha` (0..255 a pixel) is set. */
export function recolour(
  rgba: Uint8ClampedArray,
  alpha: ArrayLike<number>,
  options: RecolourOptions,
): Uint8ClampedArray {
  const n = alpha.length;
  const out = new Uint8ClampedArray(rgba);
  const lab = new Float64Array(3);
  let weight = 0;
  let sumL = 0;
  let sumC = 0;
  for (let i = 0; i < n; i++) {
    const k = alpha[i] / 255;
    if (k > 0) {
      labInto(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2], lab);
      weight += k;
      sumL += k * lab[0];
      sumC += k * Math.hypot(lab[1], lab[2]);
    }
  }
  if (weight === 0) {
    return out;
  }
  const meanL = sumL / weight;
  const meanC = sumC / weight;
  const t = new Float64Array(3);
  labInto(options.target[0], options.target[1], options.target[2], t);
  const tC = Math.hypot(t[1], t[2]);
  const tH = Math.atan2(t[2], t[1]);
  const dL = options.lightness === 'match' ? t[0] - meanL : 0;
  const grey = meanC < GREY;
  for (let i = 0; i < n; i++) {
    const k = alpha[i] / 255;
    if (k <= 0) {
      continue;
    }
    const p = i * 4;
    labInto(rgba[p], rgba[p + 1], rgba[p + 2], lab);
    const L = Math.max(0, Math.min(1, lab[0] + dL));
    const C = Math.hypot(lab[1], lab[2]);
    const newC = grey
      ? tC
      : Math.min(MAX_CHROMA, tC * (1 - KEEP_CHROMA + (KEEP_CHROMA * C) / meanC));
    const [r, g, b] = lchToRgb(L, newC, tH);
    out[p] = rgba[p] + (r - rgba[p]) * k;
    out[p + 1] = rgba[p + 1] + (g - rgba[p + 1]) * k;
    out[p + 2] = rgba[p + 2] + (b - rgba[p + 2]) * k;
  }
  return out;
}
