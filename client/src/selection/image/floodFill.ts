/**
 * The magic wand: a 4-connected fill from one tap, judged in OKLab and bounded by edges. A pixel
 * joins when it is near the seed's colour, or a small step from the region pixel next to it and
 * within a wider reach of the seed; the step rule follows shading and smooth gradients. An edge
 * ridge stops it: inside a ridge the fill only climbs, so it ends on the crest and never runs
 * down the far side into the neighbouring object. Small holes left by texture are closed.
 */
import { AB_SCALE, EDGE_SCALE, L_SCALE, wandAnalysis } from './wandEdges';

/** The slider's scale (0..255); the top of it takes everything. */
export const MAX_TOLERANCE = 255;
export const DEFAULT_TOLERANCE = 32;

/** OKLab distance at the top of the slider's useful range. */
const SEED_REACH = 0.6;
/** A neighbour step may be this share of the seed distance... */
const STEP_SHARE = 0.25;
/** ...while the pixel stays within this many seed distances. */
const FAR_SHARE = 6;
/** A gradient above this share of the seed distance is an edge; the slider moves both. */
const EDGE_SHARE = 0.35;
/** Lightness counts less than hue and chroma: shading changes it most within one object. */
const L_WEIGHT = 0.6;
/** Holes up to this share of the region close when they are mostly the region's colour. */
const HOLE_SHARE = 0.05;
/** Holes this small (share of the region, plus a few pixels) close whatever their colour. */
const SPECK_SHARE = 0.002;
const SPECK_MIN = 16;
/** On a smooth surface a fainter outline stops the fill: this many times its usual gradient... */
const LOCAL_SHARE = 2.5;
/** ...but never below this (OKLab), or noise would cut the region apart. */
const EDGE_FLOOR = 0.006;
const LOCAL_R = 7;
/** Pixels of the seed's colour added past the crest where the fill stopped. */
const RIM_LAYERS = 2;
/** How far (pixels) a tap on an outline may move to find flat ground. */
const SEED_SNAP = 3;

/** The OKLab distances the wand uses at slider value `tolerance`. */
export function wandThresholds(tolerance: number) {
  const t = Math.max(0, Math.min(MAX_TOLERANCE, Math.round(tolerance)));
  const seed = t >= MAX_TOLERANCE ? Infinity : (SEED_REACH * t) / MAX_TOLERANCE;
  return { seed, step: seed * STEP_SHARE, far: seed * FAR_SHARE, edge: seed * EDGE_SHARE };
}

export function floodFill(
  rgba: ArrayLike<number>,
  w: number,
  h: number,
  seedX: number,
  seedY: number,
  tolerance: number,
): Uint8Array {
  const n = w * h;
  const mask = new Uint8Array(n);
  const sx = Math.floor(seedX);
  const sy = Math.floor(seedY);
  if (sx < 0 || sy < 0 || sx >= w || sy >= h) {
    return mask;
  }
  const th = wandThresholds(tolerance);
  if (th.seed === Infinity) {
    return mask.fill(1);
  }
  const { lab, edge } = wandAnalysis(rgba, w, h);
  /* Distances in the quantised space: one unit of L is 1/L_SCALE, of a or b 1/AB_SCALE. */
  const kA = 1 / AB_SCALE;
  const distance = (kL: number) => (i: number, L: number, a: number, b: number) => {
    const dl = (lab[i * 3] - L) * kL;
    const da = (lab[i * 3 + 1] - a) * kA;
    const db = (lab[i * 3 + 2] - b) * kA;
    return dl * dl + da * da + db * db;
  };
  const d2 = distance(L_WEIGHT / L_SCALE);
  /* Past the crest only the seed's own colour joins: a lighter neighbour the eased lightness
     would admit is the next object. */
  const rimD2 = distance(1 / L_SCALE);
  const seedSq = th.seed * th.seed;
  const stepSq = th.step * th.step;
  const farSq = th.far * th.far;

  /* The seed colour is the mean of its 5x5 neighbours that match it, so a noisy pixel or a tap
     beside an outline does not set the colour for the whole region. */
  const tap = sy * w + sx;
  const start = seedOff(
    edge,
    w,
    h,
    sx,
    sy,
    (i) => d2(i, lab[tap * 3], lab[tap * 3 + 1], lab[tap * 3 + 2]) <= seedSq,
  );
  const sum = [0, 0, 0];
  let k = 0;
  const cx = start % w;
  const cy = (start - cx) / w;
  for (let y = Math.max(0, cy - 2); y <= Math.min(h - 1, cy + 2); y++) {
    for (let x = Math.max(0, cx - 2); x <= Math.min(w - 1, cx + 2); x++) {
      const i = y * w + x;
      if (d2(i, lab[start * 3], lab[start * 3 + 1], lab[start * 3 + 2]) <= seedSq) {
        sum[0] += lab[i * 3];
        sum[1] += lab[i * 3 + 1];
        sum[2] += lab[i * 3 + 2];
        k++;
      }
    }
  }
  const [s0, s1, s2] =
    k > 0 ? sum.map((v) => v / k) : [lab[start * 3], lab[start * 3 + 1], lab[start * 3 + 2]];
  const barrier = Math.min(
    Math.round(th.edge * EDGE_SCALE),
    Math.max(
      Math.round(EDGE_FLOOR * EDGE_SCALE),
      Math.round(LOCAL_SHARE * localEdge(edge, w, h, start)),
    ),
  );

  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;
  mask[start] = 1;
  queue[tail++] = start;
  while (head < tail) {
    const i = queue[head++];
    const ei = edge[i];
    const free = ei < barrier;
    const iL = lab[i * 3];
    const ia = lab[i * 3 + 1];
    const ib = lab[i * 3 + 2];
    for (let dir = 0; dir < 4; dir++) {
      const j = neighbour(i, dir, w, n);
      if (j < 0 || mask[j] || (!free && edge[j] <= ei)) {
        continue;
      }
      const fromSeed = d2(j, s0, s1, s2);
      if (fromSeed <= seedSq || (fromSeed <= farSq && d2(j, iL, ia, ib) <= stepSq)) {
        mask[j] = 1;
        queue[tail++] = j;
      }
    }
  }
  /* The fill stops on an outline's crest; the pixels just past it that match are the rim. */
  for (let layer = 0; layer < RIM_LAYERS; layer++) {
    const from = tail;
    for (let q = 0; q < from; q++) {
      const i = queue[q];
      for (let dir = 0; dir < 4; dir++) {
        const j = neighbour(i, dir, w, n);
        if (
          j >= 0 &&
          !mask[j] &&
          (rimD2(j, s0, s1, s2) <= seedSq ||
            rimD2(j, lab[i * 3], lab[i * 3 + 1], lab[i * 3 + 2]) <= stepSq)
        ) {
          mask[j] = 1;
          queue[tail++] = j;
        }
      }
    }
  }
  closeHoles(mask, w, h, tail, (i) => d2(i, s0, s1, s2) <= 4 * seedSq);
  return mask;
}

/** The 4-neighbour of `i` in direction 0..3 (left, right, up, down), or -1 off the picture. */
function neighbour(i: number, dir: number, w: number, n: number): number {
  if (dir === 0) {
    return i % w > 0 ? i - 1 : -1;
  }
  if (dir === 1) {
    return i % w < w - 1 ? i + 1 : -1;
  }
  if (dir === 2) {
    return i >= w ? i - w : -1;
  }
  return i + w < n ? i + w : -1;
}

/** The median edge strength around the seed: how busy the tapped surface is. */
function localEdge(edge: Uint16Array, w: number, h: number, start: number): number {
  const cx = start % w;
  const cy = (start - cx) / w;
  const values: number[] = [];
  for (let y = Math.max(0, cy - LOCAL_R); y <= Math.min(h - 1, cy + LOCAL_R); y++) {
    for (let x = Math.max(0, cx - LOCAL_R); x <= Math.min(w - 1, cx + LOCAL_R); x++) {
      values.push(edge[y * w + x]);
    }
  }
  values.sort((a, b) => a - b);
  return values[values.length >> 1];
}

/** A tap that lands on an outline moves to the flattest pixel of its colour a few pixels away. */
function seedOff(
  edge: Uint16Array,
  w: number,
  h: number,
  sx: number,
  sy: number,
  alike: (i: number) => boolean,
): number {
  let best = sy * w + sx;
  for (let y = Math.max(0, sy - SEED_SNAP); y <= Math.min(h - 1, sy + SEED_SNAP); y++) {
    for (let x = Math.max(0, sx - SEED_SNAP); x <= Math.min(w - 1, sx + SEED_SNAP); x++) {
      if (edge[y * w + x] < edge[best] && alike(y * w + x)) {
        best = y * w + x;
      }
    }
  }
  return best;
}

/**
 * Fills the region's holes (background not connected to the picture's border) that are specks,
 * or small and mostly the region's colour: texture and highlights, not a different object.
 */
function closeHoles(
  mask: Uint8Array,
  w: number,
  h: number,
  area: number,
  nearSeed: (i: number) => boolean,
) {
  const n = w * h;
  /* 0 unvisited background, 1 region, 2 background reached from the border. */
  const mark = new Uint8Array(mask);
  const queue = new Int32Array(n - area);
  let tail = 0;
  const push = (i: number) => {
    if (mark[i] === 0) {
      mark[i] = 2;
      queue[tail++] = i;
    }
  };
  for (let x = 0; x < w; x++) {
    push(x);
    push((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    push(y * w);
    push(y * w + w - 1);
  }
  const spread = (from: number) => {
    let head = from;
    while (head < tail) {
      const i = queue[head++];
      const x = i % w;
      if (x > 0) {
        push(i - 1);
      }
      if (x < w - 1) {
        push(i + 1);
      }
      if (i >= w) {
        push(i - w);
      }
      if (i + w < n) {
        push(i + w);
      }
    }
  };
  spread(0);
  if (tail === n - area) {
    return;
  }
  const speck = Math.max(SPECK_MIN, area * SPECK_SHARE);
  const small = area * HOLE_SHARE;
  for (let s = 0; s < n; s++) {
    if (mark[s] !== 0) {
      continue;
    }
    const from = tail;
    push(s);
    spread(from);
    const size = tail - from;
    if (size > small && size > speck) {
      continue;
    }
    let near = 0;
    for (let q = from; q < tail; q++) {
      near += nearSeed(queue[q]) ? 1 : 0;
    }
    if (size <= speck || near * 2 >= size) {
      for (let q = from; q < tail; q++) {
        mask[queue[q]] = 1;
      }
    }
  }
}
