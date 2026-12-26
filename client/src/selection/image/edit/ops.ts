/**
 * The edit toolbar's operations on a picture's pixels, as a list replayed from the version the
 * editor opened: geometry (crop, rotate, flip, resize), adjust and recolour change the picture,
 * annotations (pen, arrow, box, text) are drawn on top, and the eraser brings back the picture
 * under them. Undo drops the last op. Nothing here needs a model or a server.
 */
import { recolour } from './recolour';
import type { Lightness } from './recolour';

export interface Raster {
  w: number;
  h: number;
  rgba: Uint8ClampedArray;
}

export type Rgb = [number, number, number];
export type Pt = [number, number];

export type EditOp =
  | { op: 'crop'; box: [number, number, number, number] }
  | { op: 'rotate'; turns: 1 | 3 }
  | { op: 'flip'; axis: 'h' | 'v' }
  | { op: 'resize'; w: number; h: number }
  | { op: 'adjust'; brightness: number; contrast: number }
  | { op: 'recolour'; alpha: Uint8ClampedArray; target: Rgb; lightness: Lightness }
  | { op: 'pen'; points: Pt[]; colour: Rgb; width: number }
  | { op: 'arrow'; from: Pt; to: Pt; colour: Rgb; width: number }
  | { op: 'box'; box: [number, number, number, number]; colour: Rgb; width: number }
  | { op: 'text'; at: Pt; text: string; colour: Rgb; size: number }
  | { op: 'erase'; points: Pt[]; width: number };

/** Draws text as coverage (0..255 a pixel) at `at` on a w x h picture; a canvas in the page. */
export type TextRaster = (
  w: number,
  h: number,
  at: Pt,
  text: string,
  size: number,
) => Uint8ClampedArray;

export const MAX_SIDE = 4096;

const blank = (w: number, h: number): Raster => ({ w, h, rgba: new Uint8ClampedArray(w * h * 4) });
const copy = (r: Raster): Raster => ({ w: r.w, h: r.h, rgba: new Uint8ClampedArray(r.rgba) });

export function crop(src: Raster, [x, y, w, h]: [number, number, number, number]): Raster {
  const x0 = Math.max(0, Math.min(src.w - 1, Math.round(x)));
  const y0 = Math.max(0, Math.min(src.h - 1, Math.round(y)));
  const cw = Math.max(1, Math.min(src.w - x0, Math.round(w)));
  const ch = Math.max(1, Math.min(src.h - y0, Math.round(h)));
  const out = blank(cw, ch);
  for (let row = 0; row < ch; row++) {
    const from = ((y0 + row) * src.w + x0) * 4;
    out.rgba.set(src.rgba.subarray(from, from + cw * 4), row * cw * 4);
  }
  return out;
}

/** A quarter turn clockwise (`turns` 1) or anticlockwise (3). */
export function rotate(src: Raster, turns: 1 | 3): Raster {
  const out = blank(src.h, src.w);
  for (let y = 0; y < src.h; y++) {
    for (let x = 0; x < src.w; x++) {
      const nx = turns === 1 ? src.h - 1 - y : y;
      const ny = turns === 1 ? x : src.w - 1 - x;
      const s = (y * src.w + x) * 4;
      out.rgba.set(src.rgba.subarray(s, s + 4), (ny * out.w + nx) * 4);
    }
  }
  return out;
}

export function flip(src: Raster, axis: 'h' | 'v'): Raster {
  const out = blank(src.w, src.h);
  for (let y = 0; y < src.h; y++) {
    for (let x = 0; x < src.w; x++) {
      const nx = axis === 'h' ? src.w - 1 - x : x;
      const ny = axis === 'v' ? src.h - 1 - y : y;
      const s = (y * src.w + x) * 4;
      out.rgba.set(src.rgba.subarray(s, s + 4), (ny * src.w + nx) * 4);
    }
  }
  return out;
}

/** Halves by 2x2 averages while more than twice too big, then bilinear to the exact size. */
export function resize(src: Raster, w: number, h: number): Raster {
  const tw = Math.max(1, Math.min(MAX_SIDE, Math.round(w)));
  const th = Math.max(1, Math.min(MAX_SIDE, Math.round(h)));
  let cur = src;
  while (cur.w >= tw * 2 && cur.h >= th * 2) {
    const half = blank(Math.floor(cur.w / 2), Math.floor(cur.h / 2));
    for (let y = 0; y < half.h; y++) {
      for (let x = 0; x < half.w; x++) {
        for (let c = 0; c < 4; c++) {
          const at = (yy: number, xx: number) => cur.rgba[(yy * cur.w + xx) * 4 + c];
          half.rgba[(y * half.w + x) * 4 + c] =
            (at(2 * y, 2 * x) +
              at(2 * y, 2 * x + 1) +
              at(2 * y + 1, 2 * x) +
              at(2 * y + 1, 2 * x + 1)) /
            4;
        }
      }
    }
    cur = half;
  }
  if (cur.w === tw && cur.h === th) {
    return cur === src ? copy(src) : cur;
  }
  const out = blank(tw, th);
  for (let y = 0; y < th; y++) {
    const sy = Math.max(0, Math.min(cur.h - 1, ((y + 0.5) * cur.h) / th - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(cur.h - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < tw; x++) {
      const sx = Math.max(0, Math.min(cur.w - 1, ((x + 0.5) * cur.w) / tw - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(cur.w - 1, x0 + 1);
      const fx = sx - x0;
      for (let c = 0; c < 4; c++) {
        const at = (yy: number, xx: number) => cur.rgba[(yy * cur.w + xx) * 4 + c];
        const top = at(y0, x0) * (1 - fx) + at(y0, x1) * fx;
        const bottom = at(y1, x0) * (1 - fx) + at(y1, x1) * fx;
        out.rgba[(y * tw + x) * 4 + c] = top * (1 - fy) + bottom * fy;
      }
    }
  }
  return out;
}

/** Brightness and contrast, -100..100 each; 0 and 0 change nothing. */
export function adjust(src: Raster, brightness: number, contrast: number): Raster {
  const out = copy(src);
  const k = ((100 + contrast) / 100) ** 2;
  const add = brightness * 1.28;
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) {
    lut[v] = Math.round((v - 128) * k + 128 + add);
  }
  for (let i = 0; i < out.rgba.length; i += 4) {
    out.rgba[i] = lut[out.rgba[i]];
    out.rgba[i + 1] = lut[out.rgba[i + 1]];
    out.rgba[i + 2] = lut[out.rgba[i + 2]];
  }
  return out;
}

/** Anti-aliased coverage of a round-capped polyline `width` wide, as 0..1 a pixel. */
export function strokeCoverage(w: number, h: number, points: Pt[], width: number): Float32Array {
  const cover = new Float32Array(w * h);
  const r = Math.max(0.5, width / 2);
  const disc = ([cx, cy]: Pt) => {
    const x0 = Math.max(0, Math.floor(cx - r - 1));
    const x1 = Math.min(w - 1, Math.ceil(cx + r + 1));
    const y0 = Math.max(0, Math.floor(cy - r - 1));
    const y1 = Math.min(h - 1, Math.ceil(cy + r + 1));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        const c = Math.max(0, Math.min(1, r + 0.5 - d));
        const i = y * w + x;
        if (c > cover[i]) {
          cover[i] = c;
        }
      }
    }
  };
  const step = Math.max(0.5, r / 3);
  if (points.length === 1) {
    disc(points[0]);
  }
  for (let k = 1; k < points.length; k++) {
    const [ax, ay] = points[k - 1];
    const [bx, by] = points[k];
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / step));
    for (let s = 0; s <= n; s++) {
      disc([ax + ((bx - ax) * s) / n, ay + ((by - ay) * s) / n]);
    }
  }
  return cover;
}

function paint(dst: Raster, cover: ArrayLike<number>, colour: Rgb, scale = 1) {
  for (let i = 0; i < cover.length; i++) {
    const k = cover[i] * scale;
    if (k > 0) {
      const p = i * 4;
      dst.rgba[p] += (colour[0] - dst.rgba[p]) * k;
      dst.rgba[p + 1] += (colour[1] - dst.rgba[p + 1]) * k;
      dst.rgba[p + 2] += (colour[2] - dst.rgba[p + 2]) * k;
      dst.rgba[p + 3] += (255 - dst.rgba[p + 3]) * k;
    }
  }
}

/** The two short strokes of an arrow's head at `to`, at 28 degrees to the shaft. */
export function arrowHead(from: Pt, to: Pt, width: number): [Pt[], Pt[]] {
  const len = Math.max(10, width * 4);
  const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const wing = (turn: number): Pt => [
    to[0] - len * Math.cos(angle + turn),
    to[1] - len * Math.sin(angle + turn),
  ];
  return [
    [to, wing(0.49)],
    [to, wing(-0.49)],
  ];
}

export interface Rendered {
  /** What the editor shows and saves. */
  cur: Raster;
  /** The same picture without annotations: what the eraser brings back. */
  clean: Raster;
}

/** One op applied to a rendered state; returns a new state. */
export function applyOp(state: Rendered, op: EditOp, text?: TextRaster): Rendered {
  const both = (f: (r: Raster) => Raster): Rendered => ({
    cur: f(state.cur),
    clean: f(state.clean),
  });
  switch (op.op) {
    case 'crop':
      return both((r) => crop(r, op.box));
    case 'rotate':
      return both((r) => rotate(r, op.turns));
    case 'flip':
      return both((r) => flip(r, op.axis));
    case 'resize':
      return both((r) => resize(r, op.w, op.h));
    case 'adjust':
      return both((r) => adjust(r, op.brightness, op.contrast));
    case 'recolour':
      return both((r) =>
        r.w * r.h === op.alpha.length
          ? {
              w: r.w,
              h: r.h,
              rgba: recolour(r.rgba, op.alpha, { target: op.target, lightness: op.lightness }),
            }
          : copy(r),
      );
    default:
      break;
  }
  const { w, h } = state.cur;
  const cur = copy(state.cur);
  if (op.op === 'pen') {
    paint(cur, strokeCoverage(w, h, op.points, op.width), op.colour);
  } else if (op.op === 'arrow') {
    const [a, b] = arrowHead(op.from, op.to, op.width);
    const shaft = strokeCoverage(w, h, [op.from, op.to], op.width);
    for (const wing of [a, b]) {
      const c = strokeCoverage(w, h, wing, op.width);
      for (let i = 0; i < c.length; i++) {
        shaft[i] = Math.max(shaft[i], c[i]);
      }
    }
    paint(cur, shaft, op.colour);
  } else if (op.op === 'box') {
    const [x, y, bw, bh] = op.box;
    const ring: Pt[] = [
      [x, y],
      [x + bw, y],
      [x + bw, y + bh],
      [x, y + bh],
      [x, y],
    ];
    paint(cur, strokeCoverage(w, h, ring, op.width), op.colour);
  } else if (op.op === 'text') {
    if (text && op.text.trim()) {
      paint(cur, text(w, h, op.at, op.text, op.size), op.colour, 1 / 255);
    }
  } else if (op.op === 'erase') {
    const cover = strokeCoverage(w, h, op.points, op.width);
    for (let i = 0; i < cover.length; i++) {
      const k = cover[i];
      if (k > 0) {
        for (let c = 0; c < 4; c++) {
          const p = i * 4 + c;
          cur.rgba[p] += (state.clean.rgba[p] - cur.rgba[p]) * k;
        }
      }
    }
  }
  return { cur, clean: state.clean };
}

export function replay(base: Raster, ops: EditOp[], text?: TextRaster): Rendered {
  let state: Rendered = { cur: copy(base), clean: base };
  for (const op of ops) {
    state = applyOp(state, op, text);
  }
  return state;
}

/** A short account of what the ops did, stored on the version: `crop, rotate, 2 pen`. */
export function summarize(ops: EditOp[]): string {
  const counts = new Map<string, number>();
  for (const op of ops) {
    counts.set(op.op, (counts.get(op.op) ?? 0) + 1);
  }
  return [...counts]
    .map(([name, n]) => (n > 1 ? `${n} ${name}` : name))
    .join(', ')
    .slice(0, 200);
}
