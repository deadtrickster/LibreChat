/**
 * Images as a selectable type: a region is a mask the person drew (rect, lasso, wand or tap),
 * addressed as `region/<mask sha>`. The mask PNG and every edited version are stored by the
 * server per conversation; an edit is a masked replace that keeps the pixels outside the region.
 */
import axios from 'axios';
import request from './request';
import { apiBaseUrl } from './api-endpoints';
import type { FragmentSelector, SvgSelector } from './selection';

export const IMAGE_SELECTION_TYPE = 'image';

/** How a region was drawn. */
export type RegionHow = 'rect' | 'lasso' | 'wand' | 'tap';

/** `[x, y, w, h]` in the image's own pixels. */
export type PixelBox = [number, number, number, number];

/** What the server keeps about a mask beside its PNG. */
export interface ImageRegionMeta {
  sha: string;
  w: number;
  h: number;
  bbox: PixelBox;
  areaPct: number;
  colours: string[];
  how: RegionHow;
}

/** One version of one image. Version 1 is the picture as the chat first showed it. */
export interface ImageVersion {
  version: number;
  sha: string;
  w: number;
  h: number;
  parent?: number;
  /** The region an edit was allowed to change. */
  mask?: string;
  instruction?: string;
  /** `person`: saved from the edit toolbar, not made by the image editor. */
  by?: 'person';
  /** What the toolbar did, in short: `crop, rotate, 2 pen`. */
  edit?: string;
  /** The proposal this version was accepted from. */
  proposal?: string;
  createdAt?: string;
}

/** A replace the editor could not make: kept so the image can offer it again (Retry). */
export interface FailedImageEdit {
  path: string;
  base_version: number;
  instruction: string;
  error: string;
  /** The editor could not be reached at all, as opposed to refusing the edit. */
  unreachable?: boolean;
  at: string;
}

/** A model edit offered for the person to accept, reject or edit; current only once accepted. */
export interface ImageProposal {
  id: string;
  base_version: number;
  sha: string;
  w: number;
  h: number;
  mask?: string;
  instruction?: string;
  state: 'proposed' | 'accepted' | 'rejected';
  /** The version an accepted proposal became. */
  version?: number;
  createdAt?: string;
}

/** One picture's history: its versions, oldest first, and the last edit that failed, if any. */
export interface ImageHistory {
  versions: ImageVersion[];
  proposals?: ImageProposal[];
  failed?: FailedImageEdit;
}

/** Every stored image of a conversation, by container id. */
export type TImageVersions = Record<string, ImageHistory>;

export interface ImageEditResult {
  key: string;
  versions: ImageVersion[];
  version: ImageVersion;
  changed: string[];
}

export const IMAGE_SELECTION_LIMITS = {
  /** A mask or a picture the client sends, as PNG bytes. */
  pngBytes: 12 * 1024 * 1024,
  /** Outline points kept in the SvgSelector. */
  outlinePoints: 160,
  instruction: 2000,
} as const;

/** The container an image is selected in: one per picture, by its file id or its address. */
export function imageContainerId(id: string): string {
  return `image:${id}`;
}

export function regionPath(sha: string): string {
  return `region/${sha}`;
}

export function regionSha(path: string): string | null {
  const match = /(?:^|\/)region\/([0-9a-f]{16,64})$/.exec(path);
  return match ? match[1] : null;
}

/** A Media Fragments box, as the W3C FragmentSelector carries it. */
export function xywhSelector(box: PixelBox): FragmentSelector {
  return {
    type: 'FragmentSelector',
    conformsTo: 'http://www.w3.org/TR/media-frags/',
    value: `xywh=pixel:${box.map((n) => Math.round(n)).join(',')}`,
  };
}

export function parseXywh(value: string): PixelBox | null {
  const match = /^xywh=(?:pixel:)?(\d+),(\d+),(\d+),(\d+)$/.exec(value.trim());
  return match ? ([1, 2, 3, 4].map((i) => Number(match[i])) as PixelBox) : null;
}

/** Keeps at most `max` points, evenly spaced along the outline. */
function decimate(points: [number, number][], max: number): [number, number][] {
  if (points.length <= max) {
    return points;
  }
  const step = points.length / max;
  return Array.from({ length: max }, (_, i) => points[Math.floor(i * step)]);
}

/** The outline of a region as an SvgSelector over the image's own pixel space. */
export function outlineSelector(
  points: [number, number][],
  w: number,
  h: number,
  max: number = IMAGE_SELECTION_LIMITS.outlinePoints,
): SvgSelector {
  const kept = decimate(points, max);
  const list = kept.map(([x, y]) => `${Math.round(x)},${Math.round(y)}`).join(' ');
  return {
    type: 'SvgSelector',
    value: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><polygon points="${list}"/></svg>`,
  };
}

/** A tap's circle as an SvgSelector. */
export function circleSelector(cx: number, cy: number, r: number, w: number, h: number) {
  return {
    type: 'SvgSelector',
    value: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><circle cx="${Math.round(cx)}" cy="${Math.round(cy)}" r="${Math.round(r)}"/></svg>`,
  } as SvgSelector;
}

export type ParsedOutline =
  | { kind: 'polygon'; points: [number, number][]; w: number; h: number }
  | { kind: 'circle'; cx: number; cy: number; r: number; w: number; h: number }
  | { kind: 'rect'; box: PixelBox };

/** The drawable outline of a stored selector, or null for a selector of any other shape. */
export function parseOutline(selector?: FragmentSelector | SvgSelector | { type: string }) {
  if (!selector) {
    return null;
  }
  if (selector.type === 'FragmentSelector') {
    const box = parseXywh((selector as FragmentSelector).value);
    return box ? ({ kind: 'rect', box } as ParsedOutline) : null;
  }
  if (selector.type !== 'SvgSelector') {
    return null;
  }
  const value = (selector as SvgSelector).value;
  const view = /viewBox="0 0 (\d+) (\d+)"/.exec(value);
  const w = view ? Number(view[1]) : 0;
  const h = view ? Number(view[2]) : 0;
  const circle = /<circle cx="(\d+)" cy="(\d+)" r="(\d+)"/.exec(value);
  if (circle) {
    return { kind: 'circle', cx: +circle[1], cy: +circle[2], r: +circle[3], w, h } as ParsedOutline;
  }
  const polygon = /<polygon points="([^"]*)"/.exec(value);
  if (!polygon) {
    return null;
  }
  const points = polygon[1]
    .trim()
    .split(/\s+/)
    .map((pair) => pair.split(',').map(Number) as [number, number])
    .filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
  return points.length >= 3 ? ({ kind: 'polygon', points, w, h } as ParsedOutline) : null;
}

/** `region 8%`: what the chip and the model call a region. */
export function regionLabel(areaPct: number): string {
  const pct = areaPct < 1 ? Math.max(0.1, Math.round(areaPct * 10) / 10) : Math.round(areaPct);
  return `region ${pct}%`;
}

/** The rest of a region's line in the selection block. */
export function regionDetail(meta: Omit<ImageRegionMeta, 'sha'>): string {
  const box = xywhSelector(meta.bbox).value;
  const colours = meta.colours.length ? `, colours ${meta.colours.join(' ')}` : '';
  return `(${meta.how}, ${box}, ${meta.areaPct.toFixed(1)}% of ${meta.w}x${meta.h}${colours})`;
}

/** Roles whose accounts select with one tap and always send what they selected (S8). */
export const TAP_SELECT_ROLES = ['KID'] as const;

export function isTapSelectRole(role?: string | null): boolean {
  return !!role && (TAP_SELECT_ROLES as readonly string[]).includes(role.toUpperCase());
}

/* The server routes, all under one conversation the person can open. */
const root = (conversationId: string) =>
  `${apiBaseUrl()}/api/image-selection/${encodeURIComponent(conversationId)}`;

export const imageSelectionEndpoints = {
  blobs: (conversationId: string) => `${root(conversationId)}/blobs`,
  blob: (conversationId: string, sha: string) => `${root(conversationId)}/blobs/${sha}`,
  versions: (conversationId: string) => `${root(conversationId)}/versions`,
  apply: (conversationId: string) => `${root(conversationId)}/apply`,
  proposal: (conversationId: string, id: string, answer: 'accept' | 'reject') =>
    `${root(conversationId)}/proposals/${encodeURIComponent(id)}/${answer}`,
};

/** Text a saved toolbar edit may carry as its summary. */
export const IMAGE_EDIT_SUMMARY_MAX = 200;

export const imageVersionsKey = (conversationId: string) => ['imageVersions', conversationId];

/** Stores a PNG (a mask, or a picture's first version under `key`) and answers its sha. */
export const putImageSelectionBlob = async (
  conversationId: string,
  png: Blob | Uint8Array,
  params: {
    kind: 'mask' | 'image';
    meta?: Omit<ImageRegionMeta, 'sha' | 'w' | 'h'>;
    key?: string;
  },
): Promise<{ sha: string; w: number; h: number }> => {
  const query = new URLSearchParams({ kind: params.kind });
  if (params.key) {
    query.set('key', params.key);
  }
  if (params.meta) {
    query.set('meta', JSON.stringify(params.meta));
  }
  const response = await axios.post(
    `${imageSelectionEndpoints.blobs(conversationId)}?${query.toString()}`,
    png,
    { headers: { 'Content-Type': 'image/png' } },
  );
  return response.data;
};

export const getImageSelectionBlob = async (conversationId: string, sha: string): Promise<Blob> => {
  const response = await request.getResponse<Blob>(
    imageSelectionEndpoints.blob(conversationId, sha),
    { responseType: 'blob' },
  );
  return response.data;
};

export const getImageVersions = (conversationId: string): Promise<TImageVersions> =>
  request.get(imageSelectionEndpoints.versions(conversationId));

/** A masked replace of one region: the edit the image type declares (`replace`). */
export const applyImageEdit = (
  conversationId: string,
  body: {
    ref: { type: string; container: { artifact: string }; version: number; path: string };
    base_version: number;
    op: 'replace';
    args: { instruction: string };
  },
): Promise<ImageEditResult> => request.post(imageSelectionEndpoints.apply(conversationId), body);

/**
 * Stores a person's own edit of a picture as its next version. Refused (409) when the picture
 * moved past `base_version` meanwhile.
 */
export const saveImageVersion = async (
  conversationId: string,
  png: Blob | Uint8Array,
  params: { key: string; base_version: number; edit: string },
): Promise<ImageEditResult> => {
  const query = new URLSearchParams({
    key: params.key,
    base_version: String(params.base_version),
    edit: params.edit.slice(0, IMAGE_EDIT_SUMMARY_MAX),
  });
  const response = await axios.post(
    `${imageSelectionEndpoints.versions(conversationId)}?${query.toString()}`,
    png,
    { headers: { 'Content-Type': 'image/png' } },
  );
  return response.data;
};

/** Accepts a picture proposal: it becomes the next version. 409 when the picture moved since. */
export const acceptImageProposal = (
  conversationId: string,
  key: string,
  id: string,
): Promise<ImageEditResult> =>
  request.post(imageSelectionEndpoints.proposal(conversationId, id, 'accept'), { key });

/** Rejects a picture proposal: the picture stays at its version. */
export const rejectImageProposal = (
  conversationId: string,
  key: string,
  id: string,
): Promise<{ key: string; id: string; state: 'rejected' }> =>
  request.post(imageSelectionEndpoints.proposal(conversationId, id, 'reject'), { key });
