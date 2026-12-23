import { useEffect, useState } from 'react';
import { request } from 'librechat-data-provider';

/**
 * The fork's media route. The browser never holds head-api's key, so the route reads the item
 * under the signed-in user's own key and streams it through: a request the browser makes with the
 * app's credentials, not with the bare `src` of an `<img>` or a `<video>`.
 */
const AUTHENTICATED_MEDIA = /^\/api\/letibot\/media\//i;

/** Whether a source must be read through the app's own client rather than by the browser. */
export const isAuthenticatedMediaPath = (src: string): boolean => AUTHENTICATED_MEDIA.test(src);

/** What was read once stays read: a remounted row makes a new object URL of the same blob. */
const blobs = new Map<string, Promise<Blob>>();

function readBlob(src: string): Promise<Blob> {
  const cached = blobs.get(src);
  if (cached) {
    return cached;
  }
  const pending = request
    .getResponse<Blob>(src, { responseType: 'blob' })
    .then((response) => response.data);
  /* A refusal is not kept: the item may arrive, or the reader may ask again later. */
  pending.catch(() => blobs.delete(src));
  blobs.set(src, pending);
  return pending;
}

/** An object URL for a blob, revoked when the blob is replaced or the reader unmounts. */
function useObjectUrl(blob: Blob | undefined): string {
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!blob) {
      setUrl('');
      return;
    }
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  return url;
}

/**
 * A URL the browser can load for one attachment's bytes. A path the app must read with its own
 * credentials comes back as an object URL once those bytes arrive; anything the browser may load
 * as it stands comes back unchanged. Nothing is asked for until `enabled`: a row off screen reads
 * nothing. An empty string means the bytes are on their way.
 */
export function useMediaSrc(src: string, enabled = true): string {
  const authenticated = AUTHENTICATED_MEDIA.test(src);
  const [blob, setBlob] = useState<Blob | undefined>(undefined);
  useEffect(() => {
    if (!authenticated || !enabled || src === '') {
      return;
    }
    let cancelled = false;
    readBlob(src)
      .then((next) => {
        if (!cancelled) {
          setBlob(next);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [src, authenticated, enabled]);
  const objectUrl = useObjectUrl(authenticated ? blob : undefined);
  return authenticated ? objectUrl : src;
}
