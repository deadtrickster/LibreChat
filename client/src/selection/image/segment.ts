/**
 * The smart wand's server side: SAM 3.1 behind the image editor, reached through
 * `/api/image-selection/:id/segment`. The picture goes up once, scaled to SEND_SIDE, and later
 * taps send only the ref the server answered with.
 */
import { apiBaseUrl, getTokenHeader } from 'librechat-data-provider';
import type { Mask } from './mask';
import type { Pixels } from './data';

/** SAM works at 1008 px; this keeps edges sharp after the mask is scaled back up. */
export const SEND_SIDE = 1536;

export interface SegmentPoint {
  x: number;
  y: number;
  positive: boolean;
}

export interface SegmentAnswer {
  mask: Mask;
  areaPct: number;
  ms: number;
  cold: boolean;
}

export type Segmenter = (
  points: SegmentPoint[],
  onProgress: (text: string) => void,
  signal: AbortSignal,
) => Promise<SegmentAnswer>;

export class SegmentUnavailable extends Error {}

interface Upload {
  base64: string;
  scale: number;
}

async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(text);
}

/** The picture as a JPEG no larger than SEND_SIDE; scale = sent size / picture size. */
export async function prepareUpload(pixels: Pixels): Promise<Upload> {
  const scale = Math.min(1, SEND_SIDE / Math.max(pixels.w, pixels.h));
  const full = document.createElement('canvas');
  full.width = pixels.w;
  full.height = pixels.h;
  const rgba = pixels.rgba as Uint8ClampedArray<ArrayBuffer>;
  full.getContext('2d')?.putImageData(new ImageData(rgba, pixels.w, pixels.h), 0, 0);
  let canvas = full;
  if (scale < 1) {
    canvas = document.createElement('canvas');
    canvas.width = Math.round(pixels.w * scale);
    canvas.height = Math.round(pixels.h * scale);
    const context = canvas.getContext('2d');
    if (context) {
      context.imageSmoothingQuality = 'high';
      context.drawImage(full, 0, 0, canvas.width, canvas.height);
    }
  }
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', 0.88),
  );
  if (!blob) {
    throw new SegmentUnavailable('the picture could not be encoded');
  }
  return { base64: await toBase64(blob), scale };
}

/** The server's mask PNG, scaled to the picture and thresholded. */
export async function maskFromPng(base64: string, w: number, h: number): Promise<Mask> {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) {
    throw new SegmentUnavailable('no canvas');
  }
  context.imageSmoothingEnabled = true;
  context.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  const rgba = context.getImageData(0, 0, w, h).data;
  const data = new Uint8Array(w * h);
  for (let i = 0; i < data.length; i++) {
    data[i] = rgba[i * 4] > 127 ? 1 : 0;
  }
  return { w, h, data };
}

interface Line {
  progress?: string;
  ok?: boolean;
  error?: string;
  ref?: string;
  mask_png?: string;
  area_pct?: number;
  ms?: number;
  cold?: boolean;
}

/** NDJSON lines of a fetch body as they arrive. */
export async function* readLines(body: ReadableStream<Uint8Array>): AsyncGenerator<Line> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  for (;;) {
    const { done, value } = await reader.read();
    buffered += done ? decoder.decode() : decoder.decode(value, { stream: true });
    let newline: number;
    while ((newline = buffered.indexOf('\n')) >= 0) {
      const line = buffered.slice(0, newline).trim();
      buffered = buffered.slice(newline + 1);
      if (line) {
        yield JSON.parse(line) as Line;
      }
    }
    if (done) {
      if (buffered.trim()) {
        yield JSON.parse(buffered) as Line;
      }
      return;
    }
  }
}

/**
 * A segmenter for one picture in one conversation. The session's Authorization header is read at
 * each call, so a refreshed token is used.
 */
export function createSegmenter(
  conversationId: string,
  pixels: Pixels,
  authorization: () => string | undefined = getTokenHeader,
): Segmenter {
  let upload: Promise<Upload> | null = null;
  let ref: string | null = null;
  const url = `${apiBaseUrl()}/api/image-selection/${encodeURIComponent(conversationId)}/segment`;

  const send = async (points: SegmentPoint[], withImage: boolean, signal: AbortSignal) => {
    upload =
      upload ??
      prepareUpload(pixels).catch((error) => {
        upload = null;
        throw error;
      });
    const { base64, scale } = await upload;
    const scaled = points.map((p) => ({ x: p.x * scale, y: p.y * scale, positive: p.positive }));
    const body = withImage || !ref ? { points: scaled, image: base64 } : { points: scaled, ref };
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: authorization() ?? '' },
      body: JSON.stringify(body),
      signal,
    });
  };

  return async (points, onProgress, signal) => {
    let response: Response;
    try {
      response = await send(points, false, signal);
      if (response.status === 404 && ref) {
        ref = null;
        response = await send(points, true, signal);
      }
    } catch (error) {
      if (signal.aborted) {
        throw error;
      }
      throw new SegmentUnavailable('the segmenter is unreachable');
    }
    if (!response.ok || !response.body) {
      throw new SegmentUnavailable(`the segmenter answered ${response.status}`);
    }
    for await (const line of readLines(response.body)) {
      if (typeof line.progress === 'string') {
        onProgress(line.progress);
        continue;
      }
      if (!line.ok || !line.mask_png) {
        throw new SegmentUnavailable(line.error ?? 'the segmenter failed');
      }
      ref = line.ref ?? ref;
      return {
        mask: await maskFromPng(line.mask_png, pixels.w, pixels.h),
        areaPct: line.area_pct ?? 0,
        ms: line.ms ?? 0,
        cold: !!line.cold,
      };
    }
    throw new SegmentUnavailable('the segmenter stopped answering');
  };
}
