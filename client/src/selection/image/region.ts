/**
 * A drawn region, finished: its mask as a PNG and that PNG's sha (the region's id), its box,
 * area and colours, and the selector it is stored under. Regions drawn in this tab are cached
 * by sha, so a doc rebuilt from the selection alone still has their exact masks.
 */
import {
  circleSelector,
  outlineSelector,
  parseOutline,
  regionLabel,
  regionPath,
  xywhSelector,
} from 'librechat-data-provider';
import type {
  ImageRegionMeta,
  PixelBox,
  RegionHow,
  Selector,
  SelectionEntry,
} from 'librechat-data-provider';
import { dominantColours, maskArea, maskBox, maskGray, maskOutline, outlineMask } from './mask';
import type { Mask } from './mask';
import { encodePng, sha256Hex } from './png';

export interface Region extends ImageRegionMeta {
  path: string;
  selector: Selector;
  mask: Mask;
}

/** How the last shape was drawn, when the region is that one shape: its exact selector. */
export type Drawn =
  | { kind: 'rect'; box: PixelBox }
  | { kind: 'circle'; cx: number; cy: number; r: number }
  | null;

const cache = new Map<string, Region>();

/** What a stored outline says about how it was drawn; a wand's outline reads as a lasso. */
const HOW_OF: Record<'rect' | 'circle' | 'polygon', RegionHow> = {
  rect: 'rect',
  circle: 'tap',
  polygon: 'lasso',
};

export function cachedRegion(sha: string): Region | undefined {
  return cache.get(sha);
}

/** Test seam. */
export function clearRegionCache() {
  cache.clear();
}

export async function buildRegion(
  mask: Mask,
  rgba: ArrayLike<number> | null,
  how: RegionHow,
  drawn: Drawn = null,
): Promise<{ region: Region; png: Uint8Array } | null> {
  const bbox = maskBox(mask);
  if (!bbox) {
    return null;
  }
  const png = await encodePng(mask.w, mask.h, maskGray(mask), 'grey');
  const sha = await sha256Hex(png);
  let selector: Selector;
  if (drawn?.kind === 'rect') {
    selector = xywhSelector(drawn.box);
  } else if (drawn?.kind === 'circle') {
    selector = circleSelector(drawn.cx, drawn.cy, drawn.r, mask.w, mask.h);
  } else {
    selector = outlineSelector(maskOutline(mask), mask.w, mask.h);
  }
  const region: Region = {
    sha,
    path: regionPath(sha),
    w: mask.w,
    h: mask.h,
    bbox,
    areaPct: Math.round(maskArea(mask) * 100) / 100,
    colours: rgba ? dominantColours(rgba, mask) : [],
    how,
    selector,
    mask,
  };
  cache.set(sha, region);
  return { region, png };
}

/**
 * A region known only by its stored entry (a reload, another tab): the mask is drawn back from
 * the selector at the image's size. A wand region's outline is its main piece only.
 */
export function regionFromEntry(
  entry: Pick<SelectionEntry, 'ref'>,
  w: number,
  h: number,
  rgba: ArrayLike<number> | null,
): Region | null {
  const sha = /region\/([0-9a-f]+)$/.exec(entry.ref.path)?.[1];
  if (!sha) {
    return null;
  }
  const known = cache.get(sha);
  if (known && known.w === w && known.h === h) {
    return known;
  }
  const outline = parseOutline(entry.ref.selector);
  if (!outline) {
    return null;
  }
  const mask = outlineMask(outline, w, h);
  const bbox = maskBox(mask);
  if (!bbox) {
    return null;
  }
  return {
    sha,
    path: entry.ref.path,
    w,
    h,
    bbox,
    areaPct: Math.round(maskArea(mask) * 100) / 100,
    colours: rgba ? dominantColours(rgba, mask) : [],
    how: HOW_OF[outline.kind],
    selector: entry.ref.selector as Selector,
    mask,
  };
}

export const regionName = (region: Pick<Region, 'areaPct'>) => regionLabel(region.areaPct);
