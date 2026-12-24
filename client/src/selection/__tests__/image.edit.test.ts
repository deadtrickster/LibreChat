/**
 * The edit toolbar's pixel work: OKLab colour, the edge-aware wand on a gradient, the soft mask a
 * guided filter makes of it, recolour that keeps the shading, and the toolbar's ops replayed
 * with undo. None of it needs a canvas or a server.
 */
import { labToRgb, toLab } from '../image/colour';
import { floodFill, wandThresholds } from '../image/floodFill';
import { cleanMask, guidedFilter, refineMask } from '../image/edit/refine';
import { recolour } from '../image/edit/recolour';
import { applyOp, crop, flip, replay, resize, rotate, summarize } from '../image/edit/ops';
import type { EditOp, Raster } from '../image/edit/ops';
import { count, SUNSET, sunsetPixels, sunsetSky } from '../testkit/imageFixtures';

const { w, h } = SUNSET;

/** The wand as it was before OKLab: per-channel RGB distance to the seed only. */
function rgbWand(rgba: Uint8ClampedArray, sx: number, sy: number, t: number): Uint8Array {
  const mask = new Uint8Array(w * h);
  const s = (sy * w + sx) * 4;
  const stack = [sy * w + sx];
  while (stack.length > 0) {
    const i = stack.pop() as number;
    const p = i * 4;
    const near =
      Math.abs(rgba[p] - rgba[s]) <= t &&
      Math.abs(rgba[p + 1] - rgba[s + 1]) <= t &&
      Math.abs(rgba[p + 2] - rgba[s + 2]) <= t;
    if (mask[i] || !near) {
      continue;
    }
    mask[i] = 1;
    const x = i % w;
    stack.push(...(x > 0 ? [i - 1] : []), ...(x < w - 1 ? [i + 1] : []));
    stack.push(...(i >= w ? [i - w] : []), ...(i + w < w * h ? [i + w] : []));
  }
  return mask;
}

const skyCount = () => {
  let n = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      n += sunsetSky(x, y) ? 1 : 0;
    }
  }
  return n;
};

const labAt = (rgba: ArrayLike<number>, x: number, y: number) => {
  const p = (y * w + x) * 4;
  return toLab(rgba[p], rgba[p + 1], rgba[p + 2]);
};

describe('OKLab', () => {
  it('round-trips sRGB within one step a channel', () => {
    for (const c of [
      [0, 0, 0],
      [255, 255, 255],
      [12, 200, 77],
      [250, 10, 140],
    ]) {
      const back = labToRgb(...toLab(c[0], c[1], c[2]));
      back.forEach((v, i) => expect(Math.abs(v - c[i])).toBeLessThanOrEqual(1));
    }
  });

  it('puts white at L 1 and black at L 0', () => {
    expect(toLab(255, 255, 255)[0]).toBeCloseTo(1, 3);
    expect(toLab(0, 0, 0)[0]).toBeCloseTo(0, 6);
  });
});

describe('the edge-aware wand', () => {
  const rgba = sunsetPixels();

  it('follows the whole gradient sky where the RGB wand cut it in half', () => {
    const sky = skyCount();
    const before = count(rgbWand(rgba, 10, 10, 32));
    const after = floodFill(rgba, w, h, 10, 10, 32);
    expect(before / sky).toBeLessThan(0.4);
    expect(count(after) / sky).toBeGreaterThan(0.99);
    /* The hard edges stop it: no hill, no sun. */
    expect(after[150 * w + 100]).toBe(0);
    expect(after[SUNSET.sun[1] * w + SUNSET.sun[0]]).toBe(0);
  });

  it('takes nothing but the seed colour at zero, and everything at the top', () => {
    expect(count(floodFill(rgba, w, h, 10, 10, 0))).toBeLessThan(w);
    expect(count(floodFill(rgba, w, h, 10, 10, 255))).toBe(w * h);
  });

  it('scales its distances with the slider', () => {
    const low = wandThresholds(16);
    const high = wandThresholds(64);
    expect(high.seed).toBeCloseTo(low.seed * 4, 6);
    expect(low.step).toBeLessThan(low.seed);
    expect(low.far).toBeGreaterThan(low.seed);
  });
});

describe('mask refinement', () => {
  it('fills a pinhole and drops a speck', () => {
    const m = new Uint8Array(40 * 40);
    for (let y = 5; y < 35; y++) {
      m.fill(1, y * 40 + 5, y * 40 + 35);
    }
    m[20 * 40 + 20] = 0;
    m[2 * 40 + 38] = 1;
    const cleaned = cleanMask(m, 40, 40, 1);
    expect(cleaned[20 * 40 + 20]).toBe(1);
    expect(cleaned[2 * 40 + 38]).toBe(0);
    expect(cleaned[10 * 40 + 10]).toBe(1);
  });

  it('keeps a hard edge hard and gives the gradient sky a soft border only where it blends', () => {
    const rgba = sunsetPixels();
    const hard = floodFill(rgba, w, h, 10, 10, 32);
    const alpha = refineMask(hard, rgba, w, h, [70, 130, 230]);
    expect(alpha[50 * w + 100]).toBe(255);
    expect(alpha[170 * w + 100]).toBe(0);
    /* Across the sky-hill edge the alpha drops within a few pixels. */
    expect(alpha[137 * w + 100]).toBeGreaterThan(200);
    expect(alpha[143 * w + 100]).toBeLessThan(55);
  });

  it('feathers across a blended edge and stays crisp on a hard one', () => {
    /* Blue on the left, green on the right, a 7 px blend between them. */
    const bw = 100;
    const bh = 40;
    const rgba = new Uint8ClampedArray(bw * bh * 4);
    for (let y = 0; y < bh; y++) {
      for (let x = 0; x < bw; x++) {
        const t = Math.max(0, Math.min(1, (x - 46) / 7));
        rgba.set([40, Math.round(90 + t * 110), Math.round(220 - t * 170), 255], (y * bw + x) * 4);
      }
    }
    const blended = refineMask(floodFill(rgba, bw, bh, 5, 20, 24), rgba, bw, bh, [40, 90, 220]);
    const row = Array.from({ length: 14 }, (_, i) => blended[20 * bw + 42 + i]);
    expect(row.filter((v) => v > 20 && v < 235).length).toBeGreaterThanOrEqual(2);
    expect(row[0]).toBe(255);
    expect(row[13]).toBe(0);

    const sky = sunsetPixels();
    const alpha = refineMask(floodFill(sky, w, h, 10, 10, 32), sky, w, h, [70, 130, 230]);
    const column = Array.from({ length: 10 }, (_, i) => alpha[(135 + i) * w + 250]);
    expect(column.filter((v) => v > 20 && v < 235).length).toBeLessThanOrEqual(1);
  });

  it('follows the guide: a step in the guide stays a step in the output', () => {
    const n = 32;
    const guide = Float32Array.from({ length: n * n }, (_, i) => (i % n < 16 ? 0 : 1));
    const p = Float32Array.from({ length: n * n }, (_, i) => (i % n < 16 ? 1 : 0));
    const q = guidedFilter(guide, p, n, n, 3, 1e-4);
    /* A box blur of the same radius would give 4/7 and 3/7 either side of the edge. */
    expect(q[10 * n + 15]).toBeGreaterThan(0.95);
    expect(q[10 * n + 16]).toBeLessThan(0.05);
  });
});

describe('recolour', () => {
  const rgba = sunsetPixels();
  const alpha = refineMask(floodFill(rgba, w, h, 10, 10, 32), rgba, w, h, [70, 130, 230]);
  const pink: [number, number, number] = [220, 40, 160];
  const out = recolour(rgba, alpha, { target: pink, lightness: 'keep' });
  const targetHue = Math.atan2(toLab(...pink)[2], toLab(...pink)[1]);

  it('keeps every sky pixel its own lightness, so the gradient survives', () => {
    for (const x of [5, 100, 200, 295]) {
      expect(labAt(out, x, 50)[0]).toBeCloseTo(labAt(rgba, x, 50)[0], 2);
    }
    expect(labAt(out, 295, 50)[0]).toBeGreaterThan(labAt(out, 5, 50)[0] + 0.1);
  });

  it('moves the hue to the target and leaves the hill and the sun alone', () => {
    for (const x of [5, 150, 295]) {
      const [, a, b] = labAt(out, x, 50);
      const diff = Math.abs(
        Math.atan2(Math.sin(Math.atan2(b, a) - targetHue), Math.cos(Math.atan2(b, a) - targetHue)),
      );
      expect(diff).toBeLessThan(0.15);
    }
    const hill = (170 * w + 100) * 4;
    expect([...out.subarray(hill, hill + 4)]).toEqual([...rgba.subarray(hill, hill + 4)]);
    const sun = (SUNSET.sun[1] * w + SUNSET.sun[0]) * 4;
    expect([...out.subarray(sun, sun + 4)]).toEqual([...rgba.subarray(sun, sun + 4)]);
  });

  it('matches the target lightness on request', () => {
    const matched = recolour(rgba, alpha, { target: pink, lightness: 'match' });
    expect(labAt(matched, 150, 50)[0]).not.toBeCloseTo(labAt(rgba, 150, 50)[0], 2);
  });
});

describe('ops', () => {
  /* 3x2: each pixel's red is its index, so moves can be read back. */
  const small = (): Raster => {
    const rgba = new Uint8ClampedArray(3 * 2 * 4);
    for (let i = 0; i < 6; i++) {
      rgba.set([i * 10, 0, 0, 255], i * 4);
    }
    return { w: 3, h: 2, rgba };
  };
  const reds = (r: Raster) => Array.from({ length: r.w * r.h }, (_, i) => r.rgba[i * 4]);

  it('crops, rotates both ways and flips', () => {
    expect(reds(crop(small(), [1, 0, 2, 2]))).toEqual([10, 20, 40, 50]);
    const cw = rotate(small(), 1);
    expect([cw.w, cw.h]).toEqual([2, 3]);
    expect(reds(cw)).toEqual([30, 0, 40, 10, 50, 20]);
    expect(reds(rotate(rotate(small(), 1), 3))).toEqual(reds(small()));
    expect(reds(flip(small(), 'h'))).toEqual([20, 10, 0, 50, 40, 30]);
    expect(reds(flip(small(), 'v'))).toEqual([30, 40, 50, 0, 10, 20]);
  });

  it('resizes, halving first for a big step down', () => {
    const big: Raster = { w: 64, h: 32, rgba: new Uint8ClampedArray(64 * 32 * 4).fill(200) };
    const out = resize(big, 10, 5);
    expect([out.w, out.h]).toEqual([10, 5]);
    expect(out.rgba[0]).toBe(200);
    expect(resize(big, 99999, 1).w).toBe(4096);
  });

  it('draws a pen line, and the eraser brings back the picture under it', () => {
    const base: Raster = { w: 20, h: 20, rgba: new Uint8ClampedArray(20 * 20 * 4).fill(255) };
    const pen: EditOp = {
      op: 'pen',
      points: [
        [2, 10],
        [18, 10],
      ],
      colour: [255, 0, 0],
      width: 3,
    };
    const drawn = replay(base, [pen]);
    expect(drawn.cur.rgba[(10 * 20 + 10) * 4 + 1]).toBe(0);
    expect(drawn.clean.rgba[(10 * 20 + 10) * 4 + 1]).toBe(255);
    const erased = applyOp(drawn, {
      op: 'erase',
      points: [
        [0, 10],
        [20, 10],
      ],
      width: 9,
    });
    expect(erased.cur.rgba[(10 * 20 + 10) * 4 + 1]).toBe(255);
  });

  it('draws a box, an arrow and text through the rasterizer the page gives it', () => {
    const base: Raster = { w: 40, h: 40, rgba: new Uint8ClampedArray(40 * 40 * 4).fill(255) };
    const text = jest.fn((tw: number, th: number) => {
      const cover = new Uint8ClampedArray(tw * th);
      cover[5 * tw + 5] = 255;
      return cover;
    });
    const out = replay(
      base,
      [
        { op: 'box', box: [10, 10, 20, 20], colour: [0, 0, 255], width: 2 },
        { op: 'arrow', from: [2, 38], to: [38, 38], colour: [0, 255, 0], width: 2 },
        { op: 'text', at: [5, 5], text: 'hi', colour: [0, 0, 0], size: 12 },
      ],
      text,
    ).cur;
    expect(out.rgba[(10 * 40 + 20) * 4]).toBe(0);
    expect(out.rgba[(20 * 40 + 20) * 4]).toBe(255);
    expect(out.rgba[(38 * 40 + 20) * 4]).toBe(0);
    expect(text).toHaveBeenCalledWith(40, 40, [5, 5], 'hi', 12);
    expect(out.rgba[(5 * 40 + 5) * 4]).toBe(0);
  });

  it('keeps the eraser on the edited picture after a rotate and an adjust', () => {
    const base = small();
    const state = replay(base, [
      { op: 'rotate', turns: 1 },
      { op: 'adjust', brightness: 50, contrast: 0 },
      { op: 'pen', points: [[0, 0]], colour: [0, 0, 255], width: 10 },
      { op: 'erase', points: [[0, 0]], width: 20 },
    ]);
    expect(reds(state.cur)).toEqual(reds(state.clean));
    expect(state.cur.w).toBe(2);
  });

  it('summarizes the ops for the version', () => {
    const pen: EditOp = { op: 'pen', points: [], colour: [0, 0, 0], width: 1 };
    expect(summarize([{ op: 'crop', box: [0, 0, 1, 1] }, pen, pen])).toBe('crop, 2 pen');
  });
});
