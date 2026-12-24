/**
 * The bytes one media fence names: `GET {baseURL}/sessions/{model}/media/{id}`, asked with the
 * requesting user's own key and handed back as a stream for the route to pipe through. The fence
 * carries no byte, and neither does a refusal: that is head-api's own code and sentence.
 */
import { logger } from '@librechat/data-schemas';
import type { AppConfig } from '@librechat/data-schemas';
import { isPresent, resolveLetibotTarget as resolveTarget, MAX_MODEL_LENGTH } from './target';
import { headFailure } from './verbs';
import type { LetibotHeadDeps, LetibotHeadTarget } from './target';
import type { LetibotVerbFailure } from './verbs';

/** A refusal with a code the client can name and a sentence it can show. */
export type LetibotMediaFailure = LetibotVerbFailure;

/** The item's bytes as head-api sends them, with the type and length it names them by. */
export type LetibotMediaStream = {
  ok: true;
  body: ReadableStream<Uint8Array>;
  contentType: string;
  /** head-api's `Content-Length`, when it named one. */
  contentLength: number | null;
};

export type LetibotMediaResult = LetibotMediaStream | LetibotMediaFailure;

export interface LetibotMediaRequest {
  appConfig?: AppConfig | null;
  userId: string;
  endpoint: string;
  model: string;
  /** The media fence's `id`: `m-` and the front of a SHA-256, never a path. */
  mediaId: string;
  /** Cuts the read short: the browser that asked for the bytes went away. */
  signal?: AbortSignal;
}

/**
 * A media id is `m-` and hex digits. Nothing else is ever put on the wire: the id lands in a URL
 * path, and a shape this narrow cannot carry a slash, a dot or a query.
 */
const MEDIA_ID = /^m-[0-9a-f]{8,64}$/;

/** head-api reads the file (or its row) before it answers; a larger read streams after. */
export const LETIBOT_MEDIA_TIMEOUT_MS: number = 30_000;

const CONTENT_TYPE = /^[\w.+-]+\/[\w.+-]+(?:\s*;\s*[\w.+-]+=[\w.+-]+)*$/i;
const DEFAULT_CONTENT_TYPE = 'application/octet-stream';

export function isLetibotMediaId(value: unknown): value is string {
  return typeof value === 'string' && MEDIA_ID.test(value);
}

function failure(status: number, code: string, message: string): LetibotMediaFailure {
  return { ok: false, status, code, message };
}

/** Our own refusal to reach the head: `no_user_key` is a code, anything else is a sentence. */
function targetFailure(refusal: { status: number; error: string }): LetibotMediaFailure {
  const code = /^[a-z][a-z_]*$/.test(refusal.error) ? refusal.error : 'bad_request';
  return failure(refusal.status, code, refusal.error);
}

/** The type head-api names the item by, or octet-stream: a value the browser would refuse to sniff. */
function contentTypeOf(response: Response): string {
  const raw = response.headers.get('content-type')?.trim() ?? '';
  return CONTENT_TYPE.test(raw) ? raw : DEFAULT_CONTENT_TYPE;
}

function contentLengthOf(response: Response): number | null {
  const raw = response.headers.get('content-length')?.trim() ?? '';
  if (!/^\d+$/.test(raw)) {
    return null;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}

/**
 * Ask head-api for one media item. Resolves once the headers are in: a 200 is its body as a
 * stream (the route pipes it, and aborts `signal` when the browser disconnects); anything else is
 * the refusal head-api answered, by its own code.
 */
export async function fetchLetibotMedia(
  deps: LetibotHeadDeps,
  request: LetibotMediaRequest,
): Promise<LetibotMediaResult> {
  const { model, mediaId, signal } = request;
  if (!isPresent(model) || model.length > MAX_MODEL_LENGTH) {
    return failure(400, 'model_required', 'model is required');
  }
  if (!isLetibotMediaId(mediaId)) {
    return failure(400, 'bad_media_id', 'media id is required');
  }
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return targetFailure(target);
  }
  const url = mediaUrl(target, model, mediaId);
  return openLetibotBytes(deps, target.apiKey, url, signal);
}

export function mediaUrl(target: LetibotHeadTarget, model: string, mediaId: string): string {
  return `${target.baseURL}/sessions/${encodeURIComponent(model)}/media/${mediaId}`;
}

export async function openLetibotBytes(
  deps: LetibotHeadDeps,
  apiKey: string,
  url: string,
  signal?: AbortSignal,
): Promise<LetibotMediaResult> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeout = AbortSignal.timeout(deps.timeoutMs ?? LETIBOT_MEDIA_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { authorization: `Bearer ${apiKey}`, accept: '*/*' },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (response.status !== 200) {
      // The refusal is small; its body is read whole and nothing of it is streamed.
      const data = await response.json().catch(() => null);
      void response.body?.cancel().catch(() => undefined);
      return headFailure(response.status, data);
    }
    const body = response.body ?? new ReadableStream<Uint8Array>({ start: (c) => c.close() });
    return {
      ok: true,
      body,
      contentType: contentTypeOf(response),
      contentLength: contentLengthOf(response),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn('[letibot] head-api media request failed', message);
    return failure(502, 'head_unreachable', 'letibot head-api is unreachable');
  }
}
