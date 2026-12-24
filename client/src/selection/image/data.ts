/**
 * What an image surface loads: the conversation's image versions, a stored version as a page
 * address, and a picture's pixels (for the wand, colours and crops), each cached per tab.
 */
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getImageSelectionBlob,
  getImageVersions,
  imageVersionsKey,
  putImageSelectionBlob,
} from 'librechat-data-provider';
import type { TImageVersions } from 'librechat-data-provider';
import { encodePng } from './png';

/**
 * The conversation's image versions. While a picture holds a selection an edit may land on it
 * from the model's side at any moment, so the list is re-read every few seconds then.
 */
export function useImageVersions(conversationId?: string | null, watching = false) {
  return useQuery<TImageVersions>(
    imageVersionsKey(conversationId ?? ''),
    () => getImageVersions(conversationId as string),
    {
      enabled: !!conversationId,
      staleTime: 30_000,
      refetchOnWindowFocus: true,
      refetchInterval: watching ? 5_000 : false,
    },
  );
}

const blobUrls = new Map<string, Promise<string>>();

/** A stored version (by sha) as an object URL; undefined while it loads or when none is asked. */
export function useStoredImage(conversationId?: string | null, sha?: string): string | undefined {
  const [url, setUrl] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (!conversationId || !sha) {
      setUrl(undefined);
      return;
    }
    let live = true;
    let pending = blobUrls.get(sha);
    if (!pending) {
      pending = getImageSelectionBlob(conversationId, sha).then((blob) =>
        URL.createObjectURL(blob),
      );
      pending.catch(() => blobUrls.delete(sha));
      blobUrls.set(sha, pending);
    }
    pending.then((next) => live && setUrl(next)).catch(() => live && setUrl(undefined));
    return () => {
      live = false;
    };
  }, [conversationId, sha]);
  return url;
}

export interface Pixels {
  w: number;
  h: number;
  rgba: Uint8ClampedArray;
}

const pixelCache = new Map<string, Promise<Pixels>>();
const PIXEL_CACHE_MAX = 6;

/** The largest side a picture is selected at; bigger ones are not selectable. */
export const MAX_SELECT_SIDE = 4096;

export function loadPixels(src: string): Promise<Pixels> {
  const cached = pixelCache.get(src);
  if (cached) {
    return cached;
  }
  const pending = new Promise<Pixels>((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      if (!w || !h || w > MAX_SELECT_SIDE || h > MAX_SELECT_SIDE) {
        reject(new Error('image size is not selectable'));
        return;
      }
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) {
        reject(new Error('no canvas'));
        return;
      }
      context.drawImage(img, 0, 0);
      try {
        resolve({ w, h, rgba: context.getImageData(0, 0, w, h).data });
      } catch (error) {
        reject(error);
      }
    };
    img.onerror = () => reject(new Error('image did not load'));
    img.src = src;
  });
  pending.catch(() => pixelCache.delete(src));
  pixelCache.set(src, pending);
  if (pixelCache.size > PIXEL_CACHE_MAX) {
    pixelCache.delete(pixelCache.keys().next().value as string);
  }
  return pending;
}

export function usePixels(src: string | undefined, enabled: boolean): Pixels | null {
  const [pixels, setPixels] = useState<Pixels | null>(null);
  useEffect(() => {
    setPixels(null);
    if (!src || !enabled) {
      return;
    }
    let live = true;
    loadPixels(src)
      .then((next) => live && setPixels(next))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [src, enabled]);
  return pixels;
}

const storedBases = new Set<string>();

/**
 * Stores the picture as version 1 of `key`, once, so an edit has a parent. The pixels are the
 * ones the person selected on, so the mask and the parent line up exactly.
 */
export function useStoreBase() {
  const queryClient = useQueryClient();
  return async (conversationId: string, key: string, pixels: Pixels) => {
    const known = queryClient.getQueryData<TImageVersions>(imageVersionsKey(conversationId));
    const id = `${conversationId}/${key}`;
    if (known?.[key] || storedBases.has(id)) {
      return;
    }
    storedBases.add(id);
    try {
      const png = await encodePng(pixels.w, pixels.h, pixels.rgba, 'rgba');
      await putImageSelectionBlob(conversationId, png, { kind: 'image', key });
      await queryClient.invalidateQueries(imageVersionsKey(conversationId));
    } catch (error) {
      storedBases.delete(id);
      throw error;
    }
  };
}
