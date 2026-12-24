/**
 * The server half of a long turn. head-api ends a completion that outlives its stream deadline
 * (`TURN_PATIENCE`) with a `turn_continues` notice and `finish_reason: stop`, never an error, and
 * names the route that picks the same running turn up again (R734).
 *
 * LibreChat must not draw that as a provider failure or a second bubble, so the fetch the
 * endpoint's LLM client uses is wrapped: when a stream ends on that notice, the follow request is
 * sent with the same model and the same bearer, and its text is spliced into the SAME stream. The
 * one assistant message keeps growing, the notice stays where it arrived, and the loop repeats if
 * the head says the turn goes on again. An interrupt ends the turn at head-api and the follow
 * stream closes on `_Stopped._`, so a person's Stop needs nothing here.
 */
import { logger } from '@librechat/data-schemas';
import { LETIBOT_TURN_CONTINUES } from 'librechat-data-provider';
import { splitSseFrames } from './rooms';

/** The most follows one completion may make: a turn that never ends is still bounded. */
export const MAX_TURN_FOLLOWS = 32;

/** The body a follow-on completion sends besides `model`: head-api's own `follow.body`. */
export const TURN_FOLLOW_BODY: Record<string, unknown> = {
  stream: true,
  letibot: { follow: true },
};

type FetchImpl = typeof fetch;

/** The notice fence a `turn_continues` completion ends on, parsed from the content arrived so far. */
function noticeFollow(content: string): Record<string, unknown> | null {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() !== '```letibot-notice') {
      continue;
    }
    let close = i + 1;
    while (close < lines.length && lines[close].trim() !== '```') {
      close++;
    }
    if (close >= lines.length) {
      continue;
    }
    try {
      const value = JSON.parse(lines.slice(i + 1, close).join('\n')) as Record<string, unknown>;
      const code = typeof value.code === 'string' ? value.code : value.kind;
      if (code === LETIBOT_TURN_CONTINUES) {
        return value;
      }
    } catch {
      // A fence that is not JSON is not the notice this reads.
    }
  }
  return null;
}

/** Whether the content a stream has sent so far ends on head-api's `turn_continues` notice. */
export function hasTurnContinuesNotice(content: string): boolean {
  return noticeFollow(content) !== null;
}

/** The `data:` payload of one SSE frame, or null for a comment or a frame that carries none. */
function frameData(frame: string): string | null {
  const lines = frame.split('\n');
  const data: string[] = [];
  for (const line of lines) {
    if (line.startsWith('data:')) {
      data.push(line.slice(5).trimStart());
    }
  }
  return data.length === 0 ? null : data.join('\n');
}

function isEventStream(response: Response): boolean {
  const type = response.headers.get('content-type') ?? '';
  return type.toLowerCase().includes('text/event-stream');
}

/** One chat completion request's URL, method and body, read from what the SDK handed fetch. */
async function requestShape(
  input: Parameters<FetchImpl>[0],
  init: Parameters<FetchImpl>[1],
): Promise<{ url: string; method: string; body: Record<string, unknown> | null }> {
  const request = input instanceof Request ? input : null;
  const url = request != null ? request.url : String(input);
  const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
  let raw: unknown = init?.body;
  if (raw == null && request != null && method !== 'GET' && method !== 'HEAD') {
    try {
      raw = await request.clone().text();
    } catch {
      raw = null;
    }
  }
  if (typeof raw !== 'string' || raw.trim() === '') {
    return { url, method, body: null };
  }
  try {
    const body = JSON.parse(raw) as Record<string, unknown>;
    return { url, method, body };
  } catch {
    return { url, method, body: null };
  }
}

/** The follow request: the same URL the completion used, the same headers and bearer, head-api's body. */
function followInit(
  init: Parameters<FetchImpl>[1],
  request: Request | null,
  model: string,
): RequestInit {
  const headers = new Headers(init?.headers ?? request?.headers ?? undefined);
  headers.set('content-type', 'application/json');
  headers.set('accept', 'text/event-stream');
  return {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...TURN_FOLLOW_BODY, model }),
    ...(init?.signal == null ? {} : { signal: init.signal }),
  };
}

/** Every complete SSE frame of one response body, in order. */
async function* responseFrames(response: Response): AsyncGenerator<string> {
  const reader = response.body?.getReader();
  if (reader == null) {
    return;
  }
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) {
        break;
      }
      buffer += decoder.decode(next.value, { stream: true });
      const split = splitSseFrames(buffer);
      buffer = split.rest;
      for (const frame of split.frames) {
        yield frame;
      }
    }
    const tail = (buffer + decoder.decode()).trim();
    if (tail !== '') {
      yield tail;
    }
  } finally {
    reader.releaseLock?.();
  }
}

/**
 * Re-attach to the same running turn and splice its text into the stream the browser is reading.
 * The follow response is read frame by frame with the same rule: a `turn_continues` ending opens
 * one more follow, and the final finish chunk and `[DONE]` are written once the turn really ends.
 */
function continueStream(
  initial: Response,
  openFollow: () => Promise<Response | null>,
  signal?: AbortSignal | null,
): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const write = (frame: string) => {
        if (!closed) {
          controller.enqueue(encoder.encode(`${frame}\n\n`));
        }
      };
      const finish = () => {
        if (!closed) {
          closed = true;
          controller.close();
        }
      };
      try {
        let current: Response | null = initial;
        let follows = 0;
        while (current != null) {
          let content = '';
          let heldFinish: string | null = null;
          let sawDone = false;
          for await (const frame of responseFrames(current)) {
            const data = frameData(frame);
            if (data == null) {
              if (frame.trim() !== '') {
                write(frame);
              }
              continue;
            }
            if (data === '[DONE]') {
              sawDone = true;
              continue;
            }
            let chunk: { choices?: { delta?: { content?: unknown }; finish_reason?: unknown }[] };
            try {
              chunk = JSON.parse(data) as typeof chunk;
            } catch {
              write(frame);
              continue;
            }
            const choice = chunk?.choices?.[0];
            if (typeof choice?.delta?.content === 'string') {
              content += choice.delta.content;
            }
            if (choice != null && choice.finish_reason != null) {
              // Held until the stream is known to be over: an intermediate stop would end the
              // agent's turn before the rest of it arrived.
              heldFinish = frame;
              continue;
            }
            write(frame);
          }

          const notice = noticeFollow(content);
          if (notice != null && follows < MAX_TURN_FOLLOWS && signal?.aborted !== true) {
            follows += 1;
            const next = await openFollow().catch((error: unknown) => {
              logger.warn(
                '[letibot] following a running turn failed',
                error instanceof Error ? error.message : String(error),
              );
              return null;
            });
            if (next != null && next.ok && isEventStream(next)) {
              current = next;
              continue;
            }
            // The notice already told the reader the rest arrives here; a follow that cannot
            // attach ends the turn cleanly instead of drawing a provider failure.
            logger.warn('[letibot] a turn_continues completion could not re-attach');
          }
          if (heldFinish != null) {
            write(heldFinish);
          }
          if (sawDone) {
            write('data: [DONE]');
          }
          current = null;
        }
        finish();
      } catch (error) {
        if (signal?.aborted !== true) {
          logger.debug(
            '[letibot] turn stream ended early',
            error instanceof Error ? error.message : String(error),
          );
        }
        finish();
      }
    },
    cancel() {
      // The browser left: the fetch's own signal aborts the upstream read.
    },
  });
  const response = new Response(body, {
    status: initial.status,
    statusText: initial.statusText,
    headers: initial.headers,
  });
  /** The body grew: a length the head sent would cut the stream at the first turn's size. */
  response.headers.delete('content-length');
  return response;
}

/**
 * Wrap the fetch a letibot endpoint's LLM client uses. A streaming chat completion that ends on
 * head-api's `turn_continues` notice is followed on the same URL, with the same key and model,
 * and the rest of the turn is written into the same stream. Every other request and response is
 * passed through untouched.
 */
export function withLetibotTurnContinues(inner: FetchImpl): FetchImpl {
  const wrapped = async (
    input: Parameters<FetchImpl>[0],
    init: Parameters<FetchImpl>[1],
  ): Promise<Response> => {
    const shape = await requestShape(input, init);
    const isCompletion =
      shape.method === 'POST' &&
      /\/chat\/completions\/?(\?.*)?$/.test(shape.url) &&
      shape.body?.stream === true;
    const model = typeof shape.body?.model === 'string' ? shape.body.model : '';
    const response = await inner(input, init);
    if (
      !isCompletion ||
      model === '' ||
      !response.ok ||
      response.body == null ||
      !isEventStream(response)
    ) {
      return response;
    }
    const openFollow = () =>
      inner(shape.url, followInit(init, input instanceof Request ? input : null, model));
    return continueStream(response, openFollow, init?.signal);
  };
  return wrapped as FetchImpl;
}
