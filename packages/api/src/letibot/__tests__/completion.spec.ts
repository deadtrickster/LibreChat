/**
 * The long-turn follow-on: a letibot completion that ends on head-api's `turn_continues` notice is
 * picked up again on the same URL, with the same model and bearer, and its text is spliced into the
 * same stream so one assistant message keeps growing. A follow that cannot attach ends the turn
 * cleanly; every other request passes through untouched.
 */
import { TURN_FOLLOW_BODY, hasTurnContinuesNotice, withLetibotTurnContinues } from '../completion';

const URL_ = 'http://head.example.test:8792/v1/chat/completions';
const MODEL = 'e2e-session@staging';
const KEY = 'lc-user-token-0001';

const notice = {
  version: 1,
  level: 'info',
  code: 'turn_continues',
  text: 'the session is still working; the rest of this turn arrives in the chat',
  model: '',
  since_ms: 1800000,
  follow: {
    method: 'POST',
    path: '/v1/chat/completions',
    body: { stream: true, letibot: { follow: true } },
  },
};
const FENCE = ['```letibot-notice', JSON.stringify(notice), '```'].join('\n');

function chunk(delta: Record<string, unknown>, finish: string | null = null) {
  return JSON.stringify({
    id: 'chatcmpl-1',
    object: 'chat.completion.chunk',
    created: 1734567890,
    model: MODEL,
    choices: [{ index: 0, delta, finish_reason: finish }],
  });
}

function sse(lines: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) {
        controller.enqueue(encoder.encode(`data: ${line}\n\n`));
      }
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

/** The frames of a streamed answer, as `data:` payloads or raw comments. */
function framesOf(text: string): string[] {
  return text
    .split('\n\n')
    .map((frame) => frame.trim())
    .filter((frame) => frame !== '');
}

function contents(frames: string[]): string {
  let out = '';
  for (const frame of frames) {
    if (!frame.startsWith('data:') || frame.startsWith('data: [DONE]')) {
      continue;
    }
    const payload = JSON.parse(frame.slice(5).trim()) as {
      choices?: { delta?: { content?: string } }[];
    };
    out += payload.choices?.[0]?.delta?.content ?? '';
  }
  return out;
}

function finishes(frames: string[]): string[] {
  return frames
    .filter((frame) => frame.startsWith('data:') && !frame.startsWith('data: [DONE]'))
    .map((frame) => JSON.parse(frame.slice(5).trim()) as { choices?: { finish_reason?: string }[] })
    .map((payload) => payload.choices?.[0]?.finish_reason ?? '')
    .filter((reason) => reason !== '');
}

const init = {
  method: 'POST',
  headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' },
  body: JSON.stringify({ model: MODEL, stream: true, messages: [{ role: 'user', content: 'go' }] }),
};

describe('hasTurnContinuesNotice', () => {
  it('reads the notice head-api ends a long turn on, and nothing else', () => {
    expect(hasTurnContinuesNotice(`before\n\n${FENCE}\n`)).toBe(true);
    expect(
      hasTurnContinuesNotice(
        'before\n\n```letibot-notice\n{"version":1,"level":"warn","code":"provider_stall","text":"quiet","model":"","since_ms":1}\n```\n',
      ),
    ).toBe(false);
    expect(hasTurnContinuesNotice('```letibot-notice\nnot json\n```')).toBe(false);
    expect(hasTurnContinuesNotice('```letibot-notice\n{"version":1,"code":"turn_continues"')).toBe(
      false,
    );
    expect(hasTurnContinuesNotice('plain text')).toBe(false);
  });
});

describe('withLetibotTurnContinues', () => {
  it('passes an ordinary completion through untouched', async () => {
    const inner = jest.fn(() =>
      Promise.resolve(sse([chunk({ content: 'hello' }), chunk({}, 'stop'), '[DONE]'])),
    );
    const wrapped = withLetibotTurnContinues(inner as unknown as typeof fetch);
    const response = await wrapped(URL_, init);
    const frames = framesOf(await response.text());
    expect(inner).toHaveBeenCalledTimes(1);
    expect(contents(frames)).toBe('hello');
    expect(finishes(frames)).toEqual(['stop']);
    expect(frames[frames.length - 1]).toBe('data: [DONE]');
  });

  it('re-attaches on the same URL, model and bearer and splices the rest into the same stream', async () => {
    const inner = jest
      .fn()
      .mockImplementationOnce(() =>
        Promise.resolve(
          sse([
            chunk({ role: 'assistant', content: '' }),
            chunk({ content: 'before-the-deadline' }),
            chunk({ content: `\n\n${FENCE}\n` }),
            chunk({}, 'stop'),
            '[DONE]',
          ]),
        ),
      )
      .mockImplementationOnce(() =>
        Promise.resolve(
          sse([chunk({ content: 'after-the-deadline' }), chunk({}, 'stop'), '[DONE]']),
        ),
      );
    const wrapped = withLetibotTurnContinues(inner as unknown as typeof fetch);
    const response = await wrapped(URL_, init);
    const frames = framesOf(await response.text());

    expect(inner).toHaveBeenCalledTimes(2);
    const [url, follow] = inner.mock.calls[1] as [string, RequestInit];
    expect(url).toBe(URL_);
    expect(follow.method).toBe('POST');
    const headers = new Headers(follow.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${KEY}`);
    expect(JSON.parse(follow.body as string)).toEqual({ ...TURN_FOLLOW_BODY, model: MODEL });

    // The notice stays in the text, the continuation follows it in the same answer, and only the
    // real end carries a finish reason and `[DONE]`.
    expect(contents(frames)).toBe(`before-the-deadline\n\n${FENCE}\nafter-the-deadline`);
    expect(finishes(frames)).toEqual(['stop']);
    expect(frames.filter((frame) => frame === 'data: [DONE]')).toHaveLength(1);
    expect(frames[frames.length - 1]).toBe('data: [DONE]');
  });

  it('repeats while the head keeps saying the turn goes on', async () => {
    const longStream = (text: string) =>
      sse([
        chunk({ content: text }),
        chunk({ content: `\n\n${FENCE}\n` }),
        chunk({}, 'stop'),
        '[DONE]',
      ]);
    const inner = jest
      .fn()
      .mockImplementationOnce(() => Promise.resolve(longStream('part-one')))
      .mockImplementationOnce(() => Promise.resolve(longStream('part-two')))
      .mockImplementationOnce(() =>
        Promise.resolve(sse([chunk({ content: 'part-three' }), chunk({}, 'stop'), '[DONE]'])),
      );
    const wrapped = withLetibotTurnContinues(inner as unknown as typeof fetch);
    const response = await wrapped(URL_, init);
    const frames = framesOf(await response.text());

    expect(inner).toHaveBeenCalledTimes(3);
    expect(contents(frames)).toContain('part-one');
    expect(contents(frames)).toContain('part-two');
    expect(contents(frames)).toContain('part-three');
    expect(finishes(frames)).toEqual(['stop']);
    expect(frames.filter((frame) => frame === 'data: [DONE]')).toHaveLength(1);
  });

  it('ends the turn cleanly when the follow cannot attach, never as a provider failure', async () => {
    const inner = jest
      .fn()
      .mockImplementationOnce(() =>
        Promise.resolve(
          sse([
            chunk({ content: 'before' }),
            chunk({ content: `\n\n${FENCE}\n` }),
            chunk({}, 'stop'),
            '[DONE]',
          ]),
        ),
      )
      .mockImplementationOnce(() =>
        Promise.resolve(
          new Response(JSON.stringify({ error: { code: 'room_unreachable' } }), { status: 503 }),
        ),
      );
    const wrapped = withLetibotTurnContinues(inner as unknown as typeof fetch);
    const response = await wrapped(URL_, init);
    const frames = framesOf(await response.text());
    expect(contents(frames)).toContain('before');
    expect(contents(frames)).toContain('turn_continues');
    expect(finishes(frames)).toEqual(['stop']);
    expect(frames[frames.length - 1]).toBe('data: [DONE]');
  });

  it('leaves a non-completion request alone', async () => {
    const inner = jest.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );
    const wrapped = withLetibotTurnContinues(inner as unknown as typeof fetch);
    await wrapped('http://head.example.test:8792/v1/models', { method: 'GET' });
    expect(inner).toHaveBeenCalledTimes(1);
  });
});

describe('the live stream row event', () => {
  function raw(frames: string[]): Response {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const frame of frames) {
          controller.enqueue(encoder.encode(`${frame}\n\n`));
        }
        controller.close();
      },
    });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }
  const row = (item: Record<string, unknown>) => `event: row\ndata: ${JSON.stringify(item)}`;

  it('draws a notice row as its note and a user row as the prompt line, once each by seq', async () => {
    const monitor = {
      seq: 7,
      role: 'notice',
      text: '[monitor] build green',
      ts: 1,
      turn_id: null,
      of: 'monitor',
    };
    const inner = jest.fn(() =>
      Promise.resolve(
        raw([
          `data: ${chunk({ content: 'Working on it.' })}`,
          row(monitor),
          row(monitor),
          row({ seq: 8, role: 'user', text: 'and the docs too', ts: 2, turn_id: 't2' }),
          row({ seq: 9, role: 'assistant', text: 'ignored', ts: 3, turn_id: 't2' }),
          'event: something-new\ndata: {}',
          `data: ${chunk({ content: 'Done.' })}`,
          `data: ${chunk({}, 'stop')}`,
          'data: [DONE]',
        ]),
      ),
    );
    const wrapped = withLetibotTurnContinues(inner as unknown as typeof fetch);
    const response = await wrapped(URL_, init);
    const text = contents(framesOf(await response.text()));
    expect(text.match(/\\"code\\":\\"monitor\\"|"code":"monitor"/g)).toHaveLength(1);
    expect(text).toContain('build green');
    expect(text).not.toContain('[monitor]');
    expect(text).toContain('"code":"prompt"');
    expect(text).toContain('and the docs too');
    expect(text).not.toContain('ignored');
    expect(text.startsWith('Working on it.\n\n```letibot-notice\n')).toBe(true);
    expect(text.endsWith('```\n\nDone.')).toBe(true);
  });
});
