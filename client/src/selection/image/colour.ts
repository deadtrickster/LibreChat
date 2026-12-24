/**
 * sRGB to OKLab and OKLCH and back (Ottosson's matrices). OKLab distances track what a person
 * sees as "the same colour" far better than RGB, which is what the wand and recolour rely on.
 */

export type Lab = [number, number, number];

const LINEAR = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  LINEAR[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

const toByte = (v: number) => {
  const c = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
  return Math.round(Math.max(0, Math.min(1, c)) * 255);
};

/** OKLab of an 8-bit sRGB colour, written into `out` at `o`. */
export function labInto(
  r: number,
  g: number,
  b: number,
  out: ArrayLike<number> & { [i: number]: number },
  o = 0,
) {
  const lr = LINEAR[r];
  const lg = LINEAR[g];
  const lb = LINEAR[b];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  out[o] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  out[o + 1] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  out[o + 2] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
}

export function toLab(r: number, g: number, b: number): Lab {
  const out: Lab = [0, 0, 0];
  labInto(r, g, b, out);
  return out;
}

/** Linear sRGB of an OKLab colour; components may fall outside 0..1 (out of gamut). */
function labToLinear(L: number, a: number, b: number): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

const inGamut = ([r, g, b]: number[]) =>
  r >= -1e-4 && r <= 1.0001 && g >= -1e-4 && g <= 1.0001 && b >= -1e-4 && b <= 1.0001;

/**
 * An OKLCH colour as 8-bit sRGB. Out of gamut, chroma is lowered until it fits, so lightness and
 * hue (what keeps the shading) survive and only saturation gives way.
 */
export function lchToRgb(L: number, C: number, h: number): [number, number, number] {
  const cos = Math.cos(h);
  const sin = Math.sin(h);
  let lin = labToLinear(L, C * cos, C * sin);
  if (!inGamut(lin)) {
    let lo = 0;
    let hi = C;
    for (let i = 0; i < 12; i++) {
      const mid = (lo + hi) / 2;
      const test = labToLinear(L, mid * cos, mid * sin);
      if (inGamut(test)) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    lin = labToLinear(L, lo * cos, lo * sin);
  }
  return [toByte(lin[0]), toByte(lin[1]), toByte(lin[2])];
}

export function labToRgb(L: number, a: number, b: number): [number, number, number] {
  return lchToRgb(L, Math.hypot(a, b), Math.atan2(b, a));
}

export function hexToRgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) {
    return null;
  }
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export const rgbToHex = ([r, g, b]: number[]) =>
  `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
