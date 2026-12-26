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

/** Deterministic +-amp noise per pixel, so edge thresholds meet sensor-like grain. */
const grain = (i: number, amp: number) => (((i * 2654435761) >>> 0) % (2 * amp + 1)) - amp;

function paint(w: number, h: number, colour: (x: number, y: number) => number[]) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const c = colour(x, y);
      rgba.set([c[0] + grain(i, 2), c[1] + grain(i + 7, 2), c[2] + grain(i + 13, 2), 255], i * 4);
    }
  }
  return rgba;
}

/**
 * Two cushions of nearly the same yellow, side by side on a grey floor: the left `[20, 20, 80, 80]`,
 * the right `[100, 20, 80, 80]`. Their colours are closer than the wand's default reach, so only
 * the edge between them tells them apart.
 */
export const TWINS = { w: 200, h: 120, left: [20, 20, 80, 80], right: [100, 20, 80, 80] } as const;

export function twinsPixels(): Uint8ClampedArray {
  return paint(TWINS.w, TWINS.h, (x, y) => {
    if (inside(x, y, [...TWINS.left])) {
      return [232, 200, 64];
    }
    if (inside(x, y, [...TWINS.right])) {
      return [214, 186, 96];
    }
    return [128, 128, 128];
  });
}

/**
 * A yellow chair back, an ellipse lit from the left: lightness falls by about half across it,
 * against a cream wall. Centre `[cx, cy]`, radii `[rx, ry]`.
 */
export const SHADED = { w: 240, h: 180, cx: 120, cy: 90, rx: 90, ry: 70 } as const;

export const shadedInside = (x: number, y: number) =>
  ((x - SHADED.cx) / SHADED.rx) ** 2 + ((y - SHADED.cy) / SHADED.ry) ** 2 < 1;

export function shadedPixels(): Uint8ClampedArray {
  return paint(SHADED.w, SHADED.h, (x, y) => {
    if (!shadedInside(x, y)) {
      return [238, 228, 205];
    }
    const lit = 1 - 0.55 * ((x - (SHADED.cx - SHADED.rx)) / (2 * SHADED.rx));
    return [235 * lit, 196 * lit, 52 * lit];
  });
}

/**
 * A yellow object whose edge against a pale wall is out of focus: the colours blend over `blur`
 * pixels around column `at`. Each step is small enough for a colour-only creep to walk across.
 */
export const SOFT = { w: 200, h: 100, at: 100, blur: 10 } as const;

export function softPixels(): Uint8ClampedArray {
  const a = [228, 196, 60];
  const b = [238, 222, 176];
  return paint(SOFT.w, SOFT.h, (x) => {
    const t = Math.max(0, Math.min(1, (x - SOFT.at + SOFT.blur / 2) / SOFT.blur));
    return a.map((v, k) => v + (b[k] - v) * t);
  });
}
