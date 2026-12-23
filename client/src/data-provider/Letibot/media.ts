import { useQuery } from '@tanstack/react-query';
import { QueryKeys, apiBaseUrl, request } from 'librechat-data-provider';

/**
 * The bytes of one media item a letibot tool row shows. The browser never holds head-api's key, so
 * it asks the fork's route, naming the session by its endpoint and model as it does for the cards;
 * the route reads head-api with the user's own stored key and streams the item through. The query
 * is idle until the row it belongs to is on screen: a conversation's media is never fetched for a
 * row the reader has not reached.
 */
const query = (endpoint: string, model: string) =>
  `endpoint=${encodeURIComponent(endpoint)}&model=${encodeURIComponent(model)}`;

export const letibotMediaUrl = (endpoint: string, model: string, mediaId: string): string =>
  `${apiBaseUrl()}/api/letibot/media/${encodeURIComponent(mediaId)}?${query(endpoint, model)}`;

export const letibotMediaKey = (endpoint: string, model: string, mediaId: string) => [
  QueryKeys.letibotMedia,
  endpoint,
  model,
  mediaId,
];

export type LetibotMediaBlob = {
  blob: Blob;
  /** The type the route answered with: the item's own, as head-api sniffed or named it. */
  contentType: string;
};

/** What the route refused, in head-api's words: its code (`no_media`, `outside_workspace`, `too_large`…) and sentence. */
export class LetibotMediaError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'LetibotMediaError';
    this.status = status;
    this.code = code;
  }
}

/** A blob's text where the platform's Blob has no `text()`: through a FileReader. */
function blobText(blob: Blob): Promise<string> {
  if (typeof blob.text === 'function') {
    return blob.text();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('could not read the answer'));
    reader.readAsText(blob);
  });
}

const isBlob = (value: unknown): value is Blob =>
  Object.prototype.toString.call(value) === '[object Blob]';

/** The route's `{ error: { code, message } }` out of the blob a refused answer left behind. */
export async function letibotMediaRefusal(error: unknown): Promise<LetibotMediaError> {
  const response = (error as { response?: { status?: number; data?: unknown } } | null)?.response;
  const status = typeof response?.status === 'number' ? response.status : 0;
  let code = '';
  let message = '';
  let data: unknown = response?.data;
  if (isBlob(data)) {
    try {
      data = JSON.parse(await blobText(data));
    } catch {
      // Not JSON: the status is all the refusal has to say.
    }
  }
  if (typeof data === 'object' && data !== null) {
    const refusal = (data as { error?: { code?: unknown; message?: unknown } }).error;
    code = typeof refusal?.code === 'string' ? refusal.code : '';
    message = typeof refusal?.message === 'string' ? refusal.message : '';
  }
  const byStatus: Record<number, string> = {
    401: 'unauthorized',
    403: 'not_owner',
    404: 'no_media',
  };
  return new LetibotMediaError(
    status,
    code || byStatus[status] || 'head_failed',
    message || `the media could not be read (${status || 'no answer'})`,
  );
}

export const fetchLetibotMedia = async (
  endpoint: string,
  model: string,
  mediaId: string,
): Promise<LetibotMediaBlob> => {
  try {
    const response = await request.getResponse(letibotMediaUrl(endpoint, model, mediaId), {
      responseType: 'blob',
    });
    const type = response.headers?.['content-type'];
    return { blob: response.data as Blob, contentType: typeof type === 'string' ? type : '' };
  } catch (error) {
    throw await letibotMediaRefusal(error);
  }
};

/** One item's bytes, fetched while `enabled` and kept for the conversation: a remounted row does not
 *  refetch what it already read, and a refusal is not retried on its own. */
export const useLetibotMediaQuery = (
  endpoint: string,
  model: string,
  mediaId: string,
  enabled: boolean,
) =>
  useQuery<LetibotMediaBlob, LetibotMediaError>(
    letibotMediaKey(endpoint, model, mediaId),
    () => fetchLetibotMedia(endpoint, model, mediaId),
    {
      enabled: enabled && endpoint !== '' && model !== '' && mediaId !== '',
      retry: false,
      staleTime: Infinity,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    },
  );
