/**
 * What the wand reads from a picture, computed once per picture: OKLab quantised to a byte per
 * channel, and an edge map. The edge map is the largest colour gradient over three scales, so a
 * sharp outline and a soft, out-of-focus one both register as a ridge the fill will not cross.
 */
import { labInto } from './colour';

export interface WandAnalysis {
  w: number;
  h: number;
  /** OKLab per pixel, 3 bytes: L * 255, then a and b offset by AB_OFFSET and scaled by AB_SCALE. */
  lab: Uint8ClampedArray;
  /** Gradient magnitude in OKLab units times EDGE_SCALE. */
  edge: Uint16Array;
}

export const L_SCALE = 255;
export const AB_OFFSET = 0.32;
export const AB_SCALE = 255 / 0.64;
export const EDGE_SCALE = 32768;

/** Coarser scales count a little less, so a sharp edge's crest stays at full resolution. */
const HALF_WEIGHT = 0.85;
const QUARTER_WEIGHT = 0.7;

export function labPlanes(rgba: ArrayLike<number>, w: number, h: number): Uint8ClampedArray {
  const n = w * h;
  const lab = new Uint8ClampedArray(n * 3);
  const out = new Float64Array(3);
  let lastR = -1;
  let lastG = -1;
  let lastB = -1;
  let qL = 0;
  let qa = 0;
  let qb = 0;
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    /* Flat runs are common in pictures; skip the cube roots for a repeat. */
    if (r !== lastR || g !== lastG || b !== lastB) {
      labInto(r, g, b, out);
      qL = out[0] * L_SCALE;
      qa = (out[1] + AB_OFFSET) * AB_SCALE;
      qb = (out[2] + AB_OFFSET) * AB_SCALE;
      lastR = r;
      lastG = g;
      lastB = b;
    }
    lab[i * 3] = qL;
    lab[i * 3 + 1] = qa;
    lab[i * 3 + 2] = qb;
  }
  return lab;
}

/**
 * Sobel magnitude (normalised so a step of d reads d) over three float planes, and the gradient's
 * direction in four steps (0 across x, 1 down-right, 2 across y, 3 down-left) from the channels'
 * structure tensor, so opposite gradients in two channels do not cancel.
 */
function sobel(L: Float32Array, A: Float32Array, B: Float32Array, w: number, h: number) {
  const planes = [L, A, B];
  const mag = new Float32Array(w * h);
  const dir = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const ym = y > 0 ? y - 1 : 0;
    const yp = y < h - 1 ? y + 1 : h - 1;
    for (let x = 0; x < w; x++) {
      const xm = x > 0 ? x - 1 : 0;
      const xp = x < w - 1 ? x + 1 : w - 1;
      const a = ym * w + xm;
      const b = ym * w + x;
      const c = ym * w + xp;
      const d = y * w + xm;
      const f = y * w + xp;
      const g = yp * w + xm;
      const k = yp * w + x;
      const m = yp * w + xp;
      let jxx = 0;
      let jyy = 0;
      let jxy = 0;
      for (const p of planes) {
        const gx = (p[c] + 2 * p[f] + p[m] - p[a] - 2 * p[d] - p[g]) / 4;
        const gy = (p[g] + 2 * p[k] + p[m] - p[a] - 2 * p[b] - p[c]) / 4;
        jxx += gx * gx;
        jyy += gy * gy;
        jxy += gx * gy;
      }
      const i = y * w + x;
      mag[i] = Math.sqrt(jxx + jyy);
      const diff = jxx - jyy;
      const vx = diff + Math.sqrt(diff * diff + 4 * jxy * jxy);
      const vy = 2 * jxy;
      const ax = Math.abs(vx);
      const ay = Math.abs(vy);
      if (ax === 0 && ay === 0) {
        dir[i] = jyy > jxx ? 2 : 0;
      } else if (ay <= 0.4142 * ax) {
        dir[i] = 0;
      } else if (ax <= 0.4142 * ay) {
        dir[i] = 2;
      } else {
        dir[i] = vx * vy > 0 ? 1 : 3;
      }
    }
  }
  return { mag, dir };
}

/** Steps to the two neighbours along each gradient direction. */
const ALONG: Array<[number, number]> = [
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
];

/**
 * Non-maximum suppression: only the crest of each gradient survives, so an outline is a line
 * one pixel wide wherever it is, rather than a band as wide as the blur that made it.
 */
function thin(mag: Float32Array, dir: Uint8Array, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const v = mag[i];
      if (v === 0) {
        continue;
      }
      const [dx, dy] = ALONG[dir[i]];
      const x0 = x - dx;
      const y0 = y - dy;
      const x1 = x + dx;
      const y1 = y + dy;
      const before = x0 >= 0 && x0 < w && y0 >= 0 && y0 < h ? mag[y0 * w + x0] : 0;
      const after = x1 >= 0 && x1 < w && y1 >= 0 && y1 < h ? mag[y1 * w + x1] : 0;
      if (v >= before && v > after) {
        out[i] = v;
      }
    }
  }
  return out;
}

/** 2x2 box downscale of three planes. */
function halve(planes: Float32Array[], w: number, h: number) {
  const hw = Math.max(1, w >> 1);
  const hh = Math.max(1, h >> 1);
  const out = planes.map(() => new Float32Array(hw * hh));
  for (let y = 0; y < hh; y++) {
    const y0 = Math.min(h - 1, 2 * y);
    const y1 = Math.min(h - 1, 2 * y + 1);
    for (let x = 0; x < hw; x++) {
      const x0 = Math.min(w - 1, 2 * x);
      const x1 = Math.min(w - 1, 2 * x + 1);
      for (let ch = 0; ch < planes.length; ch++) {
        const p = planes[ch];
        out[ch][y * hw + x] =
          (p[y0 * w + x0] + p[y0 * w + x1] + p[y1 * w + x0] + p[y1 * w + x1]) / 4;
      }
    }
  }
  return { planes: out, w: hw, h: hh };
}

/** Bilinear sample of a plane `s` times smaller, at full-resolution pixel (x, y). */
function sampler(p: Float32Array, pw: number, ph: number, s: number) {
  return (x: number, y: number) => {
    const fx = Math.max(0, Math.min(pw - 1, (x + 0.5) / s - 0.5));
    const fy = Math.max(0, Math.min(ph - 1, (y + 0.5) / s - 0.5));
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const x1 = Math.min(pw - 1, x0 + 1);
    const y1 = Math.min(ph - 1, y0 + 1);
    const tx = fx - x0;
    const ty = fy - y0;
    const top = p[y0 * pw + x0] * (1 - tx) + p[y0 * pw + x1] * tx;
    const bot = p[y1 * pw + x0] * (1 - tx) + p[y1 * pw + x1] * tx;
    return top * (1 - ty) + bot * ty;
  };
}

export function edgeMap(lab: Uint8ClampedArray, w: number, h: number): Uint16Array {
  const n = w * h;
  const L = new Float32Array(n);
  const A = new Float32Array(n);
  const B = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    L[i] = lab[i * 3] / L_SCALE;
    A[i] = lab[i * 3 + 1] / AB_SCALE;
    B[i] = lab[i * 3 + 2] / AB_SCALE;
  }
  const full = sobel(L, A, B, w, h).mag;
  const half = halve([L, A, B], w, h);
  const quarter = halve(half.planes, half.w, half.h);
  /* Coarse scales keep only their crests, so a coarse outline is a narrow ridge where the soft
     edge is, not a smear that covers a small object whole. */
  const s2 = sobel(half.planes[0], half.planes[1], half.planes[2], half.w, half.h);
  const s4 = sobel(quarter.planes[0], quarter.planes[1], quarter.planes[2], quarter.w, quarter.h);
  const e2 = thin(s2.mag, s2.dir, half.w, half.h);
  const e4 = thin(s4.mag, s4.dir, quarter.w, quarter.h);
  const at2 = sampler(e2, half.w, half.h, 2);
  const at4 = sampler(e4, quarter.w, quarter.h, 4);
  const edge = new Uint16Array(n);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const e = Math.max(full[i], HALF_WEIGHT * at2(x, y), QUARTER_WEIGHT * at4(x, y));
      edge[i] = Math.min(65535, Math.round(e * EDGE_SCALE));
    }
  }
  return maxFilter(edge, w, h);
}

/** 3x3 maximum, separable: closes the one-pixel gaps a noisy outline leaves in its ridge. */
function maxFilter(src: Uint16Array, w: number, h: number): Uint16Array {
  const rows = new Uint16Array(src.length);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) {
      let m = src[o + x];
      if (x > 0 && src[o + x - 1] > m) {
        m = src[o + x - 1];
      }
      if (x < w - 1 && src[o + x + 1] > m) {
        m = src[o + x + 1];
      }
      rows[o + x] = m;
    }
  }
  const out = new Uint16Array(src.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let m = rows[i];
      if (y > 0 && rows[i - w] > m) {
        m = rows[i - w];
      }
      if (y < h - 1 && rows[i + w] > m) {
        m = rows[i + w];
      }
      out[i] = m;
    }
  }
  return out;
}

export function analyseWand(rgba: ArrayLike<number>, w: number, h: number): WandAnalysis {
  const lab = labPlanes(rgba, w, h);
  return { w, h, lab, edge: edgeMap(lab, w, h) };
}

const cache = new WeakMap<object, WandAnalysis>();

/** The analysis of `rgba`, computed here when no worker has delivered it yet. */
export function wandAnalysis(rgba: ArrayLike<number>, w: number, h: number): WandAnalysis {
  const hit = cache.get(rgba as object);
  if (hit && hit.w === w && hit.h === h) {
    return hit;
  }
  const fresh = analyseWand(rgba, w, h);
  cache.set(rgba as object, fresh);
  return fresh;
}

const pending = new WeakMap<object, Promise<void>>();

function inWorker(rgba: Uint8ClampedArray, w: number, h: number): Promise<WandAnalysis> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./wandWorker.ts', import.meta.url), { type: 'module' });
    const done = () => worker.terminate();
    worker.onmessage = (event: MessageEvent<WandAnalysis>) => {
      done();
      resolve(event.data);
    };
    worker.onerror = (event) => {
      done();
      reject(event);
    };
    worker.postMessage({ rgba: rgba.slice(), w, h });
  });
}

/**
 * Starts the analysis off the main thread so the first tap does not pay for it. Resolves when
 * it is cached; without workers (tests, old browsers) the first fill computes it instead.
 */
export function prepareWand(rgba: Uint8ClampedArray, w: number, h: number): Promise<void> {
  if (cache.has(rgba) || typeof Worker === 'undefined') {
    return Promise.resolve();
  }
  const known = pending.get(rgba);
  if (known) {
    return known;
  }
  const job = inWorker(rgba, w, h)
    .then((analysis) => {
      if (!cache.has(rgba)) {
        cache.set(rgba, analysis);
      }
    })
    .catch(() => undefined);
  pending.set(rgba, job);
  return job;
}

/** The worker job still building `rgba`'s analysis, if any: a tap waits for it, not redoes it. */
export function wandPending(rgba: Uint8ClampedArray): Promise<void> | null {
  return cache.has(rgba) ? null : (pending.get(rgba) ?? null);
}
