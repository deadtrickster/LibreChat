import { useEffect, useState } from 'react';
import { useLetibotMediaQuery } from '~/data-provider/Letibot/media';
import type { LetibotMediaItem } from 'librechat-data-provider';

/** Where one item's bytes are: not asked for, on their way, refused, or ready as an object URL. */
export type MediaLoad =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; code: string; message: string }
  | { status: 'ready'; url: string; blob: Blob; contentType: string };

/** An object URL for a blob, revoked when the blob is replaced or the reader unmounts. */
export function useObjectUrl(blob: Blob | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) {
      setUrl(null);
      return;
    }
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => {
      URL.revokeObjectURL(next);
    };
  }, [blob]);
  return url;
}

/**
 * One item's bytes, asked for only while `active`: a row fetches nothing until it is on screen,
 * and what it read once stays read while the conversation is open.
 */
export function useMediaItem(
  endpoint: string,
  model: string,
  item: LetibotMediaItem,
  active: boolean,
): MediaLoad {
  const query = useLetibotMediaQuery(endpoint, model, item.id, active);
  const url = useObjectUrl(query.data?.blob);
  if (query.isError) {
    return { status: 'error', code: query.error.code, message: query.error.message };
  }
  if (query.data && url) {
    return { status: 'ready', url, blob: query.data.blob, contentType: query.data.contentType };
  }
  // react-query v4: a disabled query is `isLoading` with no data, so only a fetch in flight is loading.
  return query.isFetching ? { status: 'loading' } : { status: 'idle' };
}
