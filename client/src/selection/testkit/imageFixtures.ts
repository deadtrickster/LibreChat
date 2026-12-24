/**
 * Synthetic pictures for the image type's tests: a street (sky, a red car on a grey road, a
 * green tree) whose parts have known boxes and colours.
 */
import type { Mask } from '../image/mask';

export const STREET = { w: 200, h: 120 } as const;
/** The car, `[x, y, w, h]`. */
export const CAR: [number, number, number, number] = [60, 70, 40, 20];
/** The tree's crown, a square left of the car that reaches into the sky. */
export const TREE: [number, number, number, number] = [10, 30, 30, 40];
export const SKY_ROWS = 50;

const inside = (x: number, y: number, [bx, by, bw, bh]: number[]) =>
  x >= bx && x < bx + bw && y >= by && y < by + bh;

/** RGBA pixels of the street. The sky drifts a little in blue so the wand needs some tolerance. */
export function streetPixels(): Uint8ClampedArray {
  const { w, h } = STREET;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      let c: [number, number, number];
      if (inside(x, y, TREE)) {
        c = [30, 140, 40];
      } else if (inside(x, y, CAR)) {
        c = [210, 30, 30];
      } else if (y < SKY_ROWS) {
        c = [90 + (y % 5), 160 + (x % 7), 235 - Math.floor(y / 5)];
      } else {
        c = [128, 128, 128];
      }
      rgba[p] = c[0];
      rgba[p + 1] = c[1];
      rgba[p + 2] = c[2];
      rgba[p + 3] = 255;
    }
  }
  return rgba;
}

export const count = (mask: Mask | Uint8Array) =>
  ('data' in mask ? mask.data : mask).reduce((n, v) => n + v, 0);

/** A fake mask sha, 64 hex digits from one seed character. */
export const fakeSha = (seed: string) => seed.repeat(64).slice(0, 64);

/** A sunset sky: a horizontal gradient from blue to orange over a dark hill, a pale sun in it. */
export const SUNSET = { w: 300, h: 200, hillTop: 140, sun: [230, 60, 20] as const };

export function sunsetPixels(): Uint8ClampedArray {
  const { w, h, hillTop, sun } = SUNSET;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const t = x / (w - 1);
      let c: number[];
      if (y >= hillTop) {
        c = [40, 90, 50];
      } else if (Math.hypot(x - sun[0], y - sun[1]) < sun[2]) {
        c = [255, 240, 120];
      } else {
        c = [Math.round(70 + t * 180), Math.round(130 + t * 30), Math.round(230 - t * 150)];
      }
      rgba.set([c[0], c[1], c[2], 255], (y * w + x) * 4);
    }
  }
  return rgba;
}

/** True where (x, y) of the sunset is sky: not the hill, not the sun. */
export const sunsetSky = (x: number, y: number) =>
  y < SUNSET.hillTop && Math.hypot(x - SUNSET.sun[0], y - SUNSET.sun[1]) >= SUNSET.sun[2];
