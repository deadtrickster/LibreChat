/**
 * Region masks: one byte per pixel at the image's own size, 1 inside. Rect, lasso and tap shapes
 * are rasterised here, the wand's come from the flood fill; these combine them, measure them and
 * cut the small picture of a region the model is shown.
 */
import type { ParsedOutline, PixelBox } from 'librechat-data-provider';

export interface Mask {
  w: number;
  h: number;
  data: Uint8Array;
}

export type Point = [number, number];

export const emptyMask = (w: number, h: number): Mask => ({ w, h, data: new Uint8Array(w * h) });

export function rectMask(w: number, h: number, [x, y, bw, bh]: PixelBox): Mask {
  const mask = emptyMask(w, h);
  const x0 = Math.max(0, Math.round(x));
  const y0 = Math.max(0, Math.round(y));
  const x1 = Math.min(w, Math.round(x + bw));
  const y1 = Math.min(h, Math.round(y + bh));
  for (let row = y0; row < y1; row++) {
    mask.data.fill(1, row * w + x0, row * w + Math.max(x0, x1));
  }
  return mask;
}

export function circleMask(w: number, h: number, cx: number, cy: number, r: number): Mask {
  const mask = emptyMask(w, h);
  const y0 = Math.max(0, Math.floor(cy - r));
  const y1 = Math.min(h - 1, Math.ceil(cy + r));
  for (let y = y0; y <= y1; y++) {
    const dy = y + 0.5 - cy;
    const half = r * r - dy * dy;
    if (half < 0) {
      continue;
    }
    const dx = Math.sqrt(half);
    const x0 = Math.max(0, Math.ceil(cx - dx - 0.5));
    const x1 = Math.min(w - 1, Math.floor(cx + dx - 0.5));
    if (x1 >= x0) {
      mask.data.fill(1, y * w + x0, y * w + x1 + 1);
    }
  }
  return mask;
}

/** A closed polygon (a lasso) by the even-odd rule, sampled at pixel centres. */
export function polygonMask(w: number, h: number, points: Point[]): Mask {
  const mask = emptyMask(w, h);
  if (points.length < 3) {
    return mask;
  }
  const xs: number[] = [];
  for (let y = 0; y < h; y++) {
    const cy = y + 0.5;
    xs.length = 0;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const [xi, yi] = points[i];
      const [xj, yj] = points[j];
      if (yi > cy !== yj > cy) {
        xs.push(xi + ((cy - yi) / (yj - yi)) * (xj - xi));
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const x0 = Math.max(0, Math.ceil(xs[k] - 0.5));
      const x1 = Math.min(w - 1, Math.floor(xs[k + 1] - 0.5));
      if (x1 >= x0) {
        mask.data.fill(1, y * w + x0, y * w + x1 + 1);
      }
    }
  }
  return mask;
}

export type CombineMode = 'add' | 'subtract';

export function combine(base: Mask | null, shape: Mask, mode: CombineMode): Mask {
  const out = base ? new Uint8Array(base.data) : new Uint8Array(shape.w * shape.h);
  const add = shape.data;
  for (let i = 0; i < out.length; i++) {
    if (add[i]) {
      out[i] = mode === 'add' ? 1 : 0;
    }
  }
  return { w: shape.w, h: shape.h, data: out };
}

export function countSet(mask: Mask): number {
  let n = 0;
  for (let i = 0; i < mask.data.length; i++) {
    n += mask.data[i];
  }
  return n;
}

export function maskBox(mask: Mask): PixelBox | null {
  const { w, h, data } = mask;
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (data[row + x]) {
        if (x < x0) {
          x0 = x;
        }
        if (x > x1) {
          x1 = x;
        }
        y0 = Math.min(y0, y);
        y1 = y;
      }
    }
  }
  return x1 < 0 ? null : [x0, y0, x1 - x0 + 1, y1 - y0 + 1];
}

/** Share of the image inside the mask, in percent. */
export const maskArea = (mask: Mask): number => (100 * countSet(mask)) / (mask.w * mask.h || 1);

/** 0 and 255 per pixel: the PNG the editor reads, white inside. */
export function maskGray(mask: Mask): Uint8Array {
  const out = new Uint8Array(mask.data.length);
  for (let i = 0; i < out.length; i++) {
    out[i] = mask.data[i] ? 255 : 0;
  }
  return out;
}

/** The largest 4-connected component's pixels, labelled 1. */
function largestComponent(mask: Mask): { data: Uint8Array; start: number } | null {
  const { w, h, data } = mask;
  const label = new Int32Array(w * h);
  let best = 0;
  let bestSize = 0;
  let bestStart = -1;
  let next = 0;
  const queue = new Int32Array(w * h);
  for (let i = 0; i < data.length; i++) {
    if (!data[i] || label[i]) {
      continue;
    }
    next++;
    let head = 0;
    let tail = 0;
    queue[tail++] = i;
    label[i] = next;
    while (head < tail) {
      const p = queue[head++];
      const x = p % w;
      const around = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w];
      for (const q of around) {
        if (q >= 0 && q < data.length && data[q] && !label[q]) {
          label[q] = next;
          queue[tail++] = q;
        }
      }
    }
    if (tail > bestSize) {
      bestSize = tail;
      best = next;
      bestStart = i;
    }
  }
  if (!best) {
    return null;
  }
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) {
    out[i] = label[i] === best ? 1 : 0;
  }
  return { data: out, start: bestStart };
}

/* Moore neighbourhood, clockwise from west. */
const DX = [-1, -1, 0, 1, 1, 1, 0, -1];
const DY = [0, -1, -1, -1, 0, 1, 1, 1];

function dirTo(dx: number, dy: number): number {
  for (let d = 0; d < 8; d++) {
    if (DX[d] === dx && DY[d] === dy) {
      return d;
    }
  }
  return 0;
}

/** Douglas-Peucker on a closed outline, without recursion. */
export function simplify(points: Point[], epsilon: number): Point[] {
  if (points.length < 4) {
    return points;
  }
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop() as [number, number];
    const [ax, ay] = points[a];
    const [bx, by] = points[b];
    const same = bx === ax && by === ay;
    const len = Math.hypot(bx - ax, by - ay) || 1;
    let far = -1;
    let dist = epsilon;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = points[i];
      const d = same
        ? Math.hypot(px - ax, py - ay)
        : Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / len;
      if (d > dist) {
        dist = d;
        far = i;
      }
    }
    if (far > 0) {
      keep[far] = 1;
      stack.push([a, far], [far, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

/**
 * The outer boundary of the mask's largest piece, as pixel centres in drawing order, simplified.
 * A wand mask with holes or islands outlines its main piece; the mask stays the truth.
 */
export function maskOutline(mask: Mask, epsilon = 1): Point[] {
  const part = largestComponent(mask);
  if (!part) {
    return [];
  }
  const { w, h } = mask;
  const inside = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < w && y < h && part.data[y * w + x] === 1;
  const sx = part.start % w;
  const sy = Math.floor(part.start / w);
  const out: Point[] = [[sx + 0.5, sy + 0.5]];
  let cx = sx;
  let cy = sy;
  let back = 0;
  const limit = 4 * w * h + 8;
  for (let step = 0; step < limit; step++) {
    let moved = false;
    for (let k = 1; k <= 8; k++) {
      const d = (back + k) % 8;
      const nx = cx + DX[d];
      const ny = cy + DY[d];
      if (inside(nx, ny)) {
        const prev = (back + k - 1) % 8;
        const px = cx + DX[prev];
        const py = cy + DY[prev];
        cx = nx;
        cy = ny;
        back = dirTo(px - cx, py - cy);
        moved = true;
        break;
      }
    }
    if (!moved || (cx === sx && cy === sy)) {
      break;
    }
    out.push([cx + 0.5, cy + 0.5]);
  }
  return simplify(out, epsilon);
}

/** Up to `n` colours that cover at least 5% of the region, most common first, as #rrggbb. */
export function dominantColours(rgba: ArrayLike<number>, mask: Mask, n = 3): string[] {
  const counts = new Uint32Array(4096);
  const sums = new Float64Array(4096 * 3);
  const total = countSet(mask);
  if (!total) {
    return [];
  }
  const stride = Math.max(1, Math.ceil(total / 200_000));
  let seen = 0;
  let sampled = 0;
  for (let i = 0; i < mask.data.length; i++) {
    if (!mask.data[i] || seen++ % stride !== 0) {
      continue;
    }
    const p = i * 4;
    const bin = ((rgba[p] >> 4) << 8) | ((rgba[p + 1] >> 4) << 4) | (rgba[p + 2] >> 4);
    counts[bin]++;
    sums[bin * 3] += rgba[p];
    sums[bin * 3 + 1] += rgba[p + 1];
    sums[bin * 3 + 2] += rgba[p + 2];
    sampled++;
  }
  const bins = Array.from(counts.keys())
    .filter((bin) => counts[bin] >= sampled * 0.05)
    .sort((a, b) => counts[b] - counts[a])
    .slice(0, n);
  const hex = (v: number) => Math.round(v).toString(16).padStart(2, '0');
  return bins.map((bin) => {
    const c = counts[bin];
    return `#${hex(sums[bin * 3] / c)}${hex(sums[bin * 3 + 1] / c)}${hex(sums[bin * 3 + 2] / c)}`;
  });
}

export interface Crop {
  w: number;
  h: number;
  rgba: Uint8ClampedArray;
  /** Where the crop sits in the image, padding included. */
  box: PixelBox;
}

/**
 * The region and a margin of its surroundings, at most `maxSide` pixels a side, with everything
 * outside the region dimmed so the model sees what was meant and where it is.
 */
export function cropRegion(
  rgba: ArrayLike<number>,
  mask: Mask,
  box: PixelBox,
  maxSide = 256,
): Crop {
  const { w, h } = mask;
  const pad = Math.round(0.08 * Math.max(box[2], box[3])) + 4;
  const x0 = Math.max(0, box[0] - pad);
  const y0 = Math.max(0, box[1] - pad);
  const x1 = Math.min(w, box[0] + box[2] + pad);
  const y1 = Math.min(h, box[1] + box[3] + pad);
  const cw = x1 - x0;
  const ch = y1 - y0;
  const scale = Math.min(1, maxSide / Math.max(cw, ch));
  const ow = Math.max(1, Math.round(cw * scale));
  const oh = Math.max(1, Math.round(ch * scale));
  const out = new Uint8ClampedArray(ow * oh * 4);
  for (let oy = 0; oy < oh; oy++) {
    const sy0 = y0 + Math.floor(oy / scale);
    const sy1 = Math.min(y1, Math.max(sy0 + 1, y0 + Math.floor((oy + 1) / scale)));
    for (let ox = 0; ox < ow; ox++) {
      const sx0 = x0 + Math.floor(ox / scale);
      const sx1 = Math.min(x1, Math.max(sx0 + 1, x0 + Math.floor((ox + 1) / scale)));
      let r = 0;
      let g = 0;
      let b = 0;
      let inside = 0;
      let n = 0;
      for (let y = sy0; y < sy1; y++) {
        for (let x = sx0; x < sx1; x++) {
          const i = y * w + x;
          const p = i * 4;
          r += rgba[p];
          g += rgba[p + 1];
          b += rgba[p + 2];
          inside += mask.data[i];
          n++;
        }
      }
      const keep = inside * 2 >= n ? 1 : 0.35;
      const q = (oy * ow + ox) * 4;
      out[q] = (r / n) * keep + 128 * (1 - keep);
      out[q + 1] = (g / n) * keep + 128 * (1 - keep);
      out[q + 2] = (b / n) * keep + 128 * (1 - keep);
      out[q + 3] = 255;
    }
  }
  return { w: ow, h: oh, rgba: out, box: [x0, y0, cw, ch] };
}

/** A stored outline drawn back into a mask at `w` x `h`, scaled from the size it was drawn on. */
export function outlineMask(outline: ParsedOutline, w: number, h: number): Mask {
  if (outline.kind === 'rect') {
    return rectMask(w, h, outline.box);
  }
  const sx = outline.w ? w / outline.w : 1;
  const sy = outline.h ? h / outline.h : 1;
  if (outline.kind === 'circle') {
    return circleMask(w, h, outline.cx * sx, outline.cy * sy, outline.r * Math.min(sx, sy));
  }
  return polygonMask(
    w,
    h,
    outline.points.map(([x, y]) => [x * sx, y * sy] as Point),
  );
}

/** Area of a polygon by the shoelace formula. */
export function polygonArea(points: Point[]): number {
  let sum = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    sum += (points[j][0] + points[i][0]) * (points[j][1] - points[i][1]);
  }
  return Math.abs(sum) / 2;
}
