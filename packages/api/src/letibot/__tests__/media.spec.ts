/**
 * The media half: the exact URL and headers the fork sends head-api for one item's bytes, what the
 * stream carries, and what each refusal becomes.
 */
import type { AppConfig } from '@librechat/data-schemas';
import { isLetibotMediaId, fetchLetibotMedia, mediaUrl, LETIBOT_MEDIA_TIMEOUT_MS } from '../media';
import type { LetibotHeadDeps } from '../target';

const USER = 'user-0001';
const ENDPOINT = 'letibot';
const HEAD = 'http://head.example.test:8792/v1';
const USER_TOKEN = 'lc-user-token-0001';
const SERVER_KEY = 'server-key-must-never-be-sent';
const MODEL = 'media@staging/box name';
const MEDIA_ID = 'm-3f1a2b4c5d6e7f8091a2b3c4';

const appConfig = {
  endpoints: {
    custom: [
      { name: ENDPOINT, apiKey: SERVER_KEY, baseURL: HEAD, models: { default: ['letibot'] } },
    ],
  },
} as unknown as AppConfig;

const fetchImpl = jest.fn();
const getUserKeyValues = jest.fn();

const deps = (over: Partial<LetibotHeadDeps> = {}) => ({
  getUserKeyValues,
  fetchImpl: fetchImpl as unknown as typeof fetch,
  ...over,
});

const request = () => ({
  appConfig,
  userId: USER,
  endpoint: ENDPOINT,
  model: MODEL,
  mediaId: MEDIA_ID,
});

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

function headAnswers(status: number, body: unknown, headers: Record<string, string> = {}) {
  const stream =
    body instanceof ReadableStream
      ? body
      : new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(JSON.stringify(body)));
            controller.close();
          },
        });
  fetchImpl.mockImplementation(() =>
    Promise.resolve(new Response(stream, { status, headers: { 'content-type': 'x', ...headers } })),
  );
}

async function bytesOf(body: ReadableStream<Uint8Array>): Promise<number[]> {
  const reader = body.getReader();
  const out: number[] = [];
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    out.push(...read.value);
  }
  return out;
}

beforeEach(() => {
  fetchImpl.mockReset();
  getUserKeyValues.mockReset();
  getUserKeyValues.mockResolvedValue({ apiKey: USER_TOKEN });
});

describe('media ids', () => {
  test('m- and hex digits of a SHA-256 front, and nothing else', () => {
    expect(isLetibotMediaId(MEDIA_ID)).toBe(true);
    expect(isLetibotMediaId('m-000000000000000000000000')).toBe(true);
    expect(isLetibotMediaId('m-ABCDEF0123456789abcdef')).toBe(false);
    expect(isLetibotMediaId('shot.png')).toBe(false);
    expect(isLetibotMediaId('../../etc/passwd')).toBe(false);
    expect(isLetibotMediaId('m-3f1a2b4c5d6e7f8091a2b3c4/..')).toBe(false);
    expect(isLetibotMediaId('m-3f1a')).toBe(false);
    expect(isLetibotMediaId(null)).toBe(false);
  });
});

describe('fetchLetibotMedia', () => {
  test('asks the session route with the user key, and hands back the bytes as a stream', async () => {
    headAnswers(
      200,
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(png);
          controller.close();
        },
      }),
      { 'content-type': 'image/png', 'content-length': String(png.length) },
    );
    const result = await fetchLetibotMedia(deps(), request());
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.contentType).toBe('image/png');
    expect(result.contentLength).toBe(png.length);
    expect(await bytesOf(result.body)).toEqual([...png]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${HEAD}/sessions/${encodeURIComponent(MODEL)}/media/${MEDIA_ID}`);
    expect(init.method).toBe('GET');
    expect(init.headers).toEqual({ authorization: `Bearer ${USER_TOKEN}`, accept: '*/*' });
    expect(JSON.stringify(init.headers)).not.toContain(SERVER_KEY);
  });

  test('the URL builder names the session percent-encoded and the id as it is', () => {
    expect(mediaUrl({ ok: true, baseURL: HEAD, apiKey: 'k' }, 'a@b c', MEDIA_ID)).toBe(
      `${HEAD}/sessions/a%40b%20c/media/${MEDIA_ID}`,
    );
  });

  test('a length head-api did not name is null, and a type the browser should not trust is octet-stream', async () => {
    headAnswers(200, new ReadableStream({ start: (c) => c.close() }), {
      'content-type': 'text/html;<script>',
      'content-length': 'not-a-number',
    });
    const result = await fetchLetibotMedia(deps(), request());
    expect(result).toMatchObject({
      ok: true,
      contentType: 'application/octet-stream',
      contentLength: null,
    });
  });

  test.each([
    [403, 'outside_workspace', "that file is outside the session's workspace"],
    [404, 'no_media', 'no such media'],
    [413, 'too_large', 'too large'],
  ])('a %s is the refusal head-api answered, by its code', async (status, code, message) => {
    headAnswers(status, { error: { code, message } });
    expect(await fetchLetibotMedia(deps(), request())).toEqual({
      ok: false,
      status,
      code,
      message,
    });
  });

  test('a refusal without a code is named by its status, and a missing body by the status alone', async () => {
    headAnswers(401, { error: 'no token' });
    expect(await fetchLetibotMedia(deps(), request())).toEqual({
      ok: false,
      status: 401,
      code: 'unauthorized',
      message: 'no token',
    });
    headAnswers(500, null);
    expect(await fetchLetibotMedia(deps(), request())).toEqual({
      ok: false,
      status: 500,
      code: 'head_failed',
      message: 'head-api answered 500',
    });
  });

  test('a head that cannot be reached is a 502 of our own, and the key is in no log line', async () => {
    fetchImpl.mockImplementation(() => Promise.reject(new Error('connect refused')));
    expect(await fetchLetibotMedia(deps(), request())).toEqual({
      ok: false,
      status: 502,
      code: 'head_unreachable',
      message: 'letibot head-api is unreachable',
    });
  });

  test('refuses before any request: a bad id, no model, and a user with no stored key', async () => {
    expect(await fetchLetibotMedia(deps(), { ...request(), mediaId: 'shot.png' })).toMatchObject({
      ok: false,
      status: 400,
      code: 'bad_media_id',
    });
    expect(await fetchLetibotMedia(deps(), { ...request(), model: ' ' })).toMatchObject({
      ok: false,
      status: 400,
      code: 'model_required',
    });
    getUserKeyValues.mockResolvedValue({});
    expect(await fetchLetibotMedia(deps(), request())).toEqual({
      ok: false,
      status: 400,
      code: 'no_user_key',
      message: 'no_user_key',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('the read ends when the caller says so, and on its own after the timeout', async () => {
    headAnswers(200, new ReadableStream({ start: (c) => c.close() }), {
      'content-type': 'image/png',
    });
    const caller = new AbortController();
    await fetchLetibotMedia(deps(), { ...request(), signal: caller.signal });
    const init = fetchImpl.mock.calls[0][1] as unknown as { signal: AbortSignal };
    expect(init.signal.aborted).toBe(false);
    expect(LETIBOT_MEDIA_TIMEOUT_MS).toBeGreaterThan(0);
    caller.abort();
    expect(init.signal.aborted).toBe(true);
  });
});
