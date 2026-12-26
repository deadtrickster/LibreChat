/**
 * The image type's pixel work (S4, S5, S8): the wand's flood fill, the shapes a region is drawn
 * with, measuring and outlining a mask, its PNG encoding and sha, and the crop the model sees.
 */
import { inflateSync } from 'node:zlib';
import { webcrypto } from 'node:crypto';
import {
  circleSelector,
  outlineSelector,
  parseOutline,
  parseXywh,
  xywhSelector,
} from 'librechat-data-provider';
import { DEFAULT_TOLERANCE, floodFill } from '../image/floodFill';
import {
  circleMask,
  combine,
  countSet,
  cropRegion,
  dominantColours,
  emptyMask,
  maskArea,
  maskBox,
  maskOutline,
  outlineMask,
  polygonArea,
  polygonMask,
  rectMask,
} from '../image/mask';
import { crc32, encodePng, PNG_SIGNATURE, sha256Hex, zlibStored } from '../image/png';
import { CAR, count, SKY_ROWS, STREET, streetPixels, TREE } from '../testkit/imageFixtures';

beforeAll(() => {
  if (!globalThis.crypto?.subtle) {
    Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
  }
});

const { w, h } = STREET;

describe('floodFill', () => {
  const rgba = streetPixels();

  it('takes the whole sky from one tap at the default tolerance, and nothing else', () => {
    const mask = floodFill(rgba, w, h, 100, 10, DEFAULT_TOLERANCE);
    const treeInSky = TREE[2] * (SKY_ROWS - TREE[1]);
    expect(count(mask)).toBe(w * SKY_ROWS - treeInSky);
    expect(maskBox({ w, h, data: mask })).toEqual([0, 0, w, SKY_ROWS]);
    /* Not a pixel of the road, the car or the tree. */
    for (let y = SKY_ROWS; y < h; y++) {
      expect(mask.subarray(y * w, (y + 1) * w).some((v) => v === 1)).toBe(false);
    }
    expect(mask[(TREE[1] + 1) * w + TREE[0] + 1]).toBe(0);
  });

  it('stops at the drift a low tolerance cannot bridge', () => {
    const strict = floodFill(rgba, w, h, 100, 10, 0);
    expect(count(strict)).toBeGreaterThan(0);
    expect(count(strict)).toBeLessThan(w * 2);
  });

  it('spills into everything at the top of the slider', () => {
    expect(count(floodFill(rgba, w, h, 100, 10, 255))).toBe(w * h);
  });

  it('fills the car exactly: 4-connected, so a diagonal touch does not leak', () => {
    const car = floodFill(rgba, w, h, CAR[0] + 5, CAR[1] + 5, 10);
    expect(count(car)).toBe(CAR[2] * CAR[3]);
    const diag = new Uint8ClampedArray(4 * 4 * 4);
    const set = (x: number, y: number) => diag.set([255, 255, 255, 255], (y * 4 + x) * 4);
    set(0, 0);
    set(1, 1);
    expect(count(floodFill(diag, 4, 4, 0, 0, 0))).toBe(1);
  });

  it('returns an empty mask for a seed outside the picture', () => {
    expect(count(floodFill(rgba, w, h, -1, 5, 40))).toBe(0);
    expect(count(floodFill(rgba, w, h, w, 5, 40))).toBe(0);
  });
});

describe('masks', () => {
  it('rasterises a rect, a lasso and a tap circle to the expected areas', () => {
    expect(countSet(rectMask(w, h, [10, 10, 30, 20]))).toBe(600);
    const square = polygonMask(w, h, [
      [10, 10],
      [40, 10],
      [40, 30],
      [10, 30],
    ]);
    expect(countSet(square)).toBe(600);
    expect(maskBox(square)).toEqual([10, 10, 30, 20]);
    const triangle = polygonMask(w, h, [
      [0, 0],
      [100, 0],
      [0, 100],
    ]);
    expect(Math.abs(countSet(triangle) - 5000)).toBeLessThan(110);
    const circle = circleMask(w, h, 100, 60, 20);
    expect(Math.abs(countSet(circle) - Math.PI * 400)).toBeLessThan(40);
    expect(maskBox(circle)).toEqual([80, 40, 40, 40]);
  });

  it('adds and subtracts shapes, and measures the result', () => {
    const a = rectMask(w, h, [0, 0, 100, 120]);
    const both = combine(a, rectMask(w, h, [100, 0, 100, 120]), 'add');
    expect(maskArea(both)).toBe(100);
    const less = combine(both, rectMask(w, h, [0, 0, 200, 60]), 'subtract');
    expect(maskArea(less)).toBe(50);
    expect(maskBox(combine(less, less, 'subtract'))).toBeNull();
    expect(countSet(combine(null, a, 'add'))).toBe(100 * 120);
  });

  it('outlines a mask as a closed polygon that draws back to nearly the same pixels', () => {
    const lasso = polygonMask(w, h, [
      [55, 65],
      [105, 62],
      [110, 95],
      [58, 96],
    ]);
    const outline = maskOutline(lasso);
    expect(outline.length).toBeGreaterThanOrEqual(4);
    expect(outline.length).toBeLessThan(40);
    const back = polygonMask(w, h, outline);
    const diff = lasso.data.reduce((n, v, i) => n + (v !== back.data[i] ? 1 : 0), 0);
    expect(diff / countSet(lasso)).toBeLessThan(0.1);
    expect(Math.abs(polygonArea(outline) - countSet(lasso)) / countSet(lasso)).toBeLessThan(0.1);
    expect(maskOutline(emptyMask(4, 4))).toEqual([]);
  });

  it('names the region by its main colours', () => {
    const rgba = streetPixels();
    expect(dominantColours(rgba, rectMask(w, h, CAR))).toEqual(['#d21e1e']);
    const half = rectMask(w, h, [CAR[0] - 20, CAR[1], 40, CAR[3]]);
    expect(dominantColours(rgba, half)).toEqual(expect.arrayContaining(['#d21e1e', '#808080']));
  });

  it('crops the region with a margin, small, and dims what is outside it', () => {
    const rgba = streetPixels();
    const crop = cropRegion(rgba, rectMask(w, h, CAR), CAR);
    expect(crop.w).toBeLessThanOrEqual(256);
    expect(crop.box[0]).toBeLessThan(CAR[0]);
    expect(crop.box[2]).toBeGreaterThan(CAR[2]);
    const centre = ((crop.h >> 1) * crop.w + (crop.w >> 1)) * 4;
    expect([...crop.rgba.slice(centre, centre + 3)]).toEqual([210, 30, 30]);
    /* The road beside the car is pulled toward grey, not shown as it is. */
    expect(crop.rgba[0]).toBe(128);
    const big = new Uint8ClampedArray(2000 * 1000 * 4);
    const wide = cropRegion(big, rectMask(2000, 1000, [0, 0, 2000, 1000]), [0, 0, 2000, 1000]);
    expect(Math.max(wide.w, wide.h)).toBe(256);
  });
});

describe('selectors', () => {
  it('writes a rect as a Media Fragments xywh and reads it back', () => {
    const selector = xywhSelector([60, 70, 40, 20]);
    expect(selector).toEqual({
      type: 'FragmentSelector',
      conformsTo: 'http://www.w3.org/TR/media-frags/',
      value: 'xywh=pixel:60,70,40,20',
    });
    expect(parseXywh(selector.value)).toEqual([60, 70, 40, 20]);
    expect(parseOutline(selector)).toEqual({ kind: 'rect', box: [60, 70, 40, 20] });
  });

  it('writes outlines and taps as SvgSelectors over the picture and redraws them', () => {
    const outline = parseOutline(
      outlineSelector(
        [
          [10, 10],
          [40, 10],
          [40, 30],
          [10, 30],
        ],
        w,
        h,
      ),
    );
    expect(outline).toEqual({
      kind: 'polygon',
      points: [
        [10, 10],
        [40, 10],
        [40, 30],
        [10, 30],
      ],
      w,
      h,
    });
    expect(countSet(outlineMask(outline!, w, h))).toBe(600);
    /* The same outline on a picture twice the size scales with it. */
    expect(countSet(outlineMask(outline!, w * 2, h * 2))).toBe(2400);
    const tap = parseOutline(circleSelector(100, 60, 20, w, h));
    expect(tap).toEqual({ kind: 'circle', cx: 100, cy: 60, r: 20, w, h });
  });

  it('keeps a long outline under the stored size cap', () => {
    const many = Array.from({ length: 2000 }, (_, i): [number, number] => [
      1000 + 900 * Math.cos(i / 300),
      1000 + 900 * Math.sin(i / 300),
    ]);
    const selector = outlineSelector(many, 2048, 2048);
    expect(selector.value.length).toBeLessThan(4000);
  });
});

describe('PNG encoding', () => {
  /** The IDAT pixels of a PNG this encoder wrote, inflated. */
  function pixelsOf(png: Uint8Array) {
    const view = new DataView(png.buffer, png.byteOffset);
    let o = 8;
    const chunks: Record<string, Uint8Array> = {};
    while (o < png.length) {
      const len = view.getUint32(o);
      const type = String.fromCharCode(...png.subarray(o + 4, o + 8));
      const body = png.subarray(o + 8, o + 8 + len);
      const crc = view.getUint32(o + 8 + len);
      expect((crc32(png.subarray(o + 4, o + 8 + len)) ^ 0xffffffff) >>> 0).toBe(crc);
      chunks[type] = body;
      o += 12 + len;
    }
    const header = new DataView(chunks.IHDR.buffer, chunks.IHDR.byteOffset);
    return {
      w: header.getUint32(0),
      h: header.getUint32(4),
      colourType: chunks.IHDR[9],
      raw: new Uint8Array(inflateSync(Buffer.from(chunks.IDAT))),
      end: 'IEND' in chunks,
    };
  }

  it('encodes a grey mask the editor reads as white-on-black', async () => {
    const mask = rectMask(4, 3, [1, 1, 2, 1]);
    const png = await encodePng(
      4,
      3,
      Array.from(mask.data, (v) => v * 255),
      'grey',
    );
    expect([...png.subarray(0, 8)]).toEqual([...PNG_SIGNATURE]);
    const { w: pw, h: ph, colourType, raw, end } = pixelsOf(png);
    expect([pw, ph, colourType, end]).toEqual([4, 3, 0, true]);
    expect([...raw]).toEqual([0, 0, 0, 0, 0, 0, 0, 255, 255, 0, 0, 0, 0, 0, 0]);
  });

  it('encodes RGBA, and stored blocks span more than 64 KiB', async () => {
    const big = new Uint8Array(70_000).map((_, i) => i % 251);
    expect([...inflateSync(Buffer.from(zlibStored(big)))]).toEqual([...big]);
    const rgba = streetPixels();
    const png = await encodePng(w, h, rgba, 'rgba');
    const { colourType, raw } = pixelsOf(png);
    expect(colourType).toBe(6);
    expect(raw.length).toBe((w * 4 + 1) * h);
    expect([
      ...raw.subarray(
        1 + CAR[1] * (w * 4 + 1) + CAR[0] * 4,
        1 + CAR[1] * (w * 4 + 1) + CAR[0] * 4 + 4,
      ),
    ]).toEqual([210, 30, 30, 255]);
  });

  it('hashes the same mask to the same sha, and a different one apart', async () => {
    const a = await encodePng(w, h, rectMask(w, h, CAR).data, 'grey');
    const b = await encodePng(w, h, rectMask(w, h, CAR).data, 'grey');
    const c = await encodePng(w, h, rectMask(w, h, TREE).data, 'grey');
    expect(await sha256Hex(a)).toBe(await sha256Hex(b));
    expect(await sha256Hex(a)).not.toBe(await sha256Hex(c));
    expect(await sha256Hex(a)).toMatch(/^[0-9a-f]{64}$/);
  });
});
