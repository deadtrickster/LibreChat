/**
 * The wand against edges: two touching objects of nearly one colour, a shaded object, and an
 * out-of-focus outline. Each fixture is checked against a colour-only fill first, so a pass here
 * means the edges did the work.
 */
import { toLab } from '../image/colour';
import { DEFAULT_TOLERANCE, floodFill, wandThresholds } from '../image/floodFill';
import { analyseWand } from '../image/wandEdges';
import {
  SHADED,
  shadedInside,
  shadedPixels,
  SOFT,
  softPixels,
  TWINS,
  twinsPixels,
} from '../testkit/imageFixtures';

/** The wand without edges: seed reach plus the neighbour-step creep. */
function colourOnly(rgba: Uint8ClampedArray, w: number, h: number, sx: number, sy: number) {
  const { seed, step, far } = wandThresholds(DEFAULT_TOLERANCE);
  const lab = (i: number) => toLab(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
  const d = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const mask = new Uint8Array(w * h);
  const s0 = lab(sy * w + sx);
  const queue = [sy * w + sx];
  mask[queue[0]] = 1;
  while (queue.length) {
    const i = queue.pop() as number;
    const here = lab(i);
    const x = i % w;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
      if (j < 0 || j >= w * h || mask[j]) {
        continue;
      }
      const there = lab(j);
      const fromSeed = d(there, s0);
      if (fromSeed <= seed || (fromSeed <= far && d(there, here) <= step)) {
        mask[j] = 1;
        queue.push(j);
      }
    }
  }
  return mask;
}

/** Share of the pixels where `where` holds that the mask covers. */
function share(mask: Uint8Array, w: number, h: number, where: (x: number, y: number) => boolean) {
  let all = 0;
  let hit = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (where(x, y)) {
        all++;
        hit += mask[y * w + x];
      }
    }
  }
  return hit / all;
}

const within =
  ([bx, by, bw, bh]: readonly number[], pad = 0) =>
  (x: number, y: number) =>
    x >= bx + pad && x < bx + bw - pad && y >= by + pad && y < by + bh - pad;

describe('edge-aware wand', () => {
  it('stops at the edge between two touching objects of nearly the same colour', () => {
    const { w, h, left, right } = TWINS;
    const rgba = twinsPixels();
    expect(share(colourOnly(rgba, w, h, 50, 60), w, h, within(right))).toBeGreaterThan(0.9);

    const mask = floodFill(rgba, w, h, 50, 60, DEFAULT_TOLERANCE);
    expect(share(mask, w, h, within(left, 1))).toBeGreaterThan(0.99);
    /* The outline is a few pixels wide and its crest can fall either side; past it, nothing. */
    expect(share(mask, w, h, (x, y) => within(right)(x, y) && x >= right[0] + 4)).toBe(0);
    expect(share(mask, w, h, within(right))).toBeLessThan(0.04);
  });

  it('covers a shaded object from its lit side and leaves the wall', () => {
    const { w, h } = SHADED;
    const rgba = shadedPixels();
    const sx = SHADED.cx - 60;
    const sy = SHADED.cy;
    expect(share(colourOnly(rgba, w, h, sx, sy), w, h, shadedInside)).toBeGreaterThan(0.97);

    const mask = floodFill(rgba, w, h, sx, sy, DEFAULT_TOLERANCE);
    expect(share(mask, w, h, shadedInside)).toBeGreaterThan(0.97);
    expect(share(mask, w, h, (x, y) => !shadedInside(x, y))).toBeLessThan(0.005);
  });

  it('stops at an out-of-focus outline that a colour-only creep walks across', () => {
    const { w, h, at, blur } = SOFT;
    const rgba = softPixels();
    const wall = (x: number) => x >= at + blur / 2;
    expect(share(colourOnly(rgba, w, h, 30, 50), w, h, wall)).toBeGreaterThan(0.5);

    const mask = floodFill(rgba, w, h, 30, 50, DEFAULT_TOLERANCE);
    expect(share(mask, w, h, (x) => x < at - blur / 2)).toBeGreaterThan(0.99);
    expect(share(mask, w, h, wall)).toBe(0);
  });

  it('moves a tap that lands on an outline to the object beside it', () => {
    const { w, h, left } = TWINS;
    const mask = floodFill(twinsPixels(), w, h, left[0], 60, DEFAULT_TOLERANCE);
    expect(share(mask, w, h, within(left, 1))).toBeGreaterThan(0.99);
    expect(share(mask, w, h, within(TWINS.right))).toBeLessThan(0.04);
  });

  it('takes the sky to its hard edges and no rim from the lighter wall beside it', () => {
    const w = 400;
    const h = 260;
    const tree = [150, 0, 30, 260];
    const wall = [280, 70, 90, 120];
    const rgba = new Uint8ClampedArray(w * h * 4);
    const sky = (x: number, y: number) => y < 120 && !within(tree)(x, y) && !within(wall)(x, y);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let c = [70, 150, 60];
        if (within(tree)(x, y)) {
          c = [40, 110, 50];
        } else if (within(wall)(x, y)) {
          c = [245, 245, 245];
        } else if (y < 120) {
          c = [200 + (y % 3), 220 + (x % 4), 250];
        }
        rgba.set([c[0], c[1], c[2], 255], (y * w + x) * 4);
      }
    }
    const left = floodFill(rgba, w, h, 60, 40, DEFAULT_TOLERANCE);
    const right = floodFill(rgba, w, h, 240, 30, DEFAULT_TOLERANCE);
    const both = left.map((v, i) => v | right[i]);
    expect(share(both, w, h, sky)).toBe(1);
    expect(share(both, w, h, (x, y) => !sky(x, y))).toBe(0);
  });

  it('marks object outlines as ridges and flat areas as flat', () => {
    const { w, h } = TWINS;
    const { edge } = analyseWand(twinsPixels(), w, h);
    const between = edge[60 * w + TWINS.right[0]];
    const flat = edge[60 * w + 50];
    expect(between).toBeGreaterThan(3 * flat);
  });
});
