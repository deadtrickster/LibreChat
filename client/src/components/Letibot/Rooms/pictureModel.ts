import { MAX_ROOM_BLOB_BYTES } from '~/data-provider/Letibot/rooms';
import type { LetibotRoomAttachment } from '~/data-provider/Letibot/rooms';

/** The kinds the room stores as they are. Anything else is drawn into a JPEG first. */
export const ROOM_PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
/** A re-encoded photo's longest side. Past this a phone screen shows nothing more. */
export const MAX_PICTURE_SIDE = 2560;
/** Headroom under the room's cap, so a re-encode that lands near it is not refused. */
const TARGET_BYTES = MAX_ROOM_BLOB_BYTES - 256 * 1024;

/** The size that fits `side` on the longest edge, keeping the shape; never upscaled. */
export function fitWithin(w: number, h: number, side: number): { w: number; h: number } {
  if (w <= 0 || h <= 0) {
    return { w: 0, h: 0 };
  }
  const scale = Math.min(1, side / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)) };
}

/** Whether a file goes up as it is: a kind the room stores, and under its cap. */
export function sendsAsIs(file: { type: string; size: number }): boolean {
  return ROOM_PICTURE_TYPES.includes(file.type) && file.size <= MAX_ROOM_BLOB_BYTES;
}

/** The name a re-encoded picture goes up under: the same stem, a `.jpg` ending. */
export function jpegName(name: string): string {
  const stem = name.replace(/\.[^./]*$/, '') || 'picture';
  return `${stem}.jpg`;
}

const BLOB_REF = /^!\[[^\]\n]*\]\(blob:([0-9a-f]{64})\)$/;

/**
 * The words of a line without the `![name](blob:ID)` lines that name its own pictures: the
 * pictures are drawn, so the reference would be said twice. A reference to anything else stays.
 */
export function wordsWithoutPictures(text: string, attachments: LetibotRoomAttachment[]): string {
  if (attachments.length === 0) {
    return text;
  }
  const ids = new Set(attachments.map((a) => a.id));
  return text
    .split('\n')
    .filter((line) => {
      const match = BLOB_REF.exec(line.trim());
      return match == null || !ids.has(match[1]);
    })
    .join('\n')
    .trim();
}

async function decode(file: Blob): Promise<{ draw: CanvasImageSource; w: number; h: number }> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    return { draw: bitmap, w: bitmap.width, h: bitmap.height };
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return { draw: img, w: img.naturalWidth, h: img.naturalHeight };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function encode(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
}

/**
 * A picture the room will take: as it is when it already fits, else drawn smaller into a JPEG
 * until it is under the cap. A phone photo of 12 MB becomes a few hundred KB at 2560 px.
 */
export async function roomReady(file: File): Promise<{ blob: Blob; name: string }> {
  if (sendsAsIs(file)) {
    return { blob: file, name: file.name };
  }
  const source = await decode(file);
  let side = Math.min(MAX_PICTURE_SIDE, Math.max(source.w, source.h));
  for (let round = 0; round < 6; round++) {
    const size = fitWithin(source.w, source.h, side);
    const canvas = document.createElement('canvas');
    canvas.width = size.w;
    canvas.height = size.h;
    const ctx = canvas.getContext('2d');
    if (ctx == null) {
      break;
    }
    ctx.drawImage(source.draw, 0, 0, size.w, size.h);
    const blob = await encode(canvas, round < 2 ? 0.85 : 0.75);
    if (blob != null && blob.size <= TARGET_BYTES) {
      return { blob, name: jpegName(file.name) };
    }
    side = Math.round(side * 0.75);
  }
  throw new Error('picture_too_large');
}
