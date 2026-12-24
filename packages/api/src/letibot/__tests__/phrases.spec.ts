import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  createFilePhraseStore,
  createMemoryPhraseStore,
  createPhraseService,
  normalizeTarget,
  parseModelPhrase,
  phraseConfigFromEnv,
  phraseShapeOf,
} from '../phrases';
import type { LetibotModelPhrase, LetibotPhraseAsk } from '../phrases';

const CUBE: LetibotModelPhrase = {
  done: 'Rendered a 20 mm cube',
  running: 'Rendering a 20 mm cube…',
};

/** A model that hangs until the request is aborted, as a fetch past its timeout does. */
const HANGS = Symbol('hangs');

type Call = { url: string; init: RequestInit };

/** A model that answers `reply` to every request, and remembers what it was asked. */
function mockModel(reply: unknown, status = 200) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string | URL, init: RequestInit) => {
    calls.push({ url: String(url), init });
    if (reply === HANGS) {
      return new Promise<Response>((_, reject) => {
        init.signal?.addEventListener('abort', () =>
          reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError')),
        );
      });
    }
    if (reply instanceof Error) {
      throw reply;
    }
    return {
      ok: status < 400,
      status,
      json: async () => reply,
    } as unknown as Response;
  }) as typeof fetch;
  return { calls, fetchImpl };
}

const answer = (content: unknown) => ({ choices: [{ message: { content } }] });

function service(overrides: Partial<Parameters<typeof createPhraseService>[0]> = {}) {
  const asks: LetibotPhraseAsk[] = [];
  const deps = {
    config: { baseURL: 'http://phrases.test/v1', model: 'small' },
    store: createMemoryPhraseStore(),
    now: () => 1_000,
    onAsk: (ask: LetibotPhraseAsk) => asks.push(ask),
    ...overrides,
  };
  return { ask: createPhraseService(deps), asks, deps };
}

describe('phraseShapeOf', () => {
  it('is the tool, its sorted argument keys and the normalized target', () => {
    expect(
      phraseShapeOf({ name: 'Render_SCAD', args: { stl: 'a', name: 'b' }, target: './E2E/Cube' }),
    ).toEqual({
      key: 'render_scad|name,stl|e2e/cube',
      tool: 'render_scad',
      argKeys: ['name', 'stl'],
      target: 'e2e/cube',
    });
    expect(phraseShapeOf({ name: 't', args: '{"command":"ls"}' }).argKeys).toEqual(['command']);
    expect(phraseShapeOf({ name: 't', args: 'not json' }).argKeys).toEqual([]);
    expect(phraseShapeOf({ name: 't', args: ['a'] }).argKeys).toEqual([]);
    expect(phraseShapeOf({ name: 't' }).key).toBe('t||');
  });

  it('normalizes a target: whitespace, slashes, a leading ./, a query string, length', () => {
    expect(normalizeTarget('  src/A.rs  ')).toBe('src/a.rs');
    expect(normalizeTarget('./src\\a.rs')).toBe('src/a.rs');
    expect(normalizeTarget('https://example.com/x?y=1')).toBe('https://example.com/x');
    expect(normalizeTarget('a'.repeat(100))).toHaveLength(64);
    expect(normalizeTarget(undefined)).toBe('');
  });
});

describe('parseModelPhrase', () => {
  it('reads plain JSON, a fenced block, or JSON inside prose, and finishes the running tense', () => {
    expect(parseModelPhrase('{"done":"Rendered a cube","running":"Rendering a cube"}')).toEqual({
      done: 'Rendered a cube',
      running: 'Rendering a cube…',
    });
    expect(
      parseModelPhrase('```json\n{"done":"rendered a cube","running":"rendering a cube."}\n```'),
    ).toEqual({
      done: 'Rendered a cube',
      running: 'Rendering a cube…',
    });
    expect(
      parseModelPhrase('Sure! {"done":"Ran it","running":"Running it…"} hope that helps'),
    ).toEqual({
      done: 'Ran it',
      running: 'Running it…',
    });
  });

  it('refuses anything a row could not show as one line', () => {
    expect(parseModelPhrase('no json here')).toBeNull();
    expect(parseModelPhrase('{"done":"Only one tense"}')).toBeNull();
    expect(parseModelPhrase(`{"done":"${'x'.repeat(90)}","running":"…"}`)).toBeNull();
    expect(parseModelPhrase('{"done":"Says \\"hello\\"","running":"Saying"}')).toBeNull();
    expect(parseModelPhrase(undefined)).toBeNull();
  });
});

describe('createPhraseService', () => {
  it('asks the model once per shape, then answers from the store', async () => {
    const model = mockModel(answer(JSON.stringify(CUBE)));
    const { ask, asks } = service({ fetchImpl: model.fetchImpl });

    const first = await ask('u1', { name: 'render_scad', args: { name: 'cube' } });
    expect(first).toEqual({ ok: true, phrase: CUBE, cached: false });
    const second = await ask('u1', { name: 'render_scad', args: { name: 'cube' } });
    expect(second).toEqual({ ok: true, phrase: CUBE, cached: true });
    const elsewhere = await ask('u2', { name: 'render_scad', args: { name: 'sphere' } });
    expect(elsewhere.ok && elsewhere.cached).toBe(true);
    expect(model.calls).toHaveLength(1);
    expect(asks).toHaveLength(1);
  });

  it('sends the tool, the argument keys and the target, never the argument values', async () => {
    const model = mockModel(answer(JSON.stringify(CUBE)));
    const { ask } = service({
      fetchImpl: model.fetchImpl,
      config: { baseURL: 'http://phrases.test/v1/', model: 'small', apiKey: 'k' },
    });

    await ask('u1', {
      name: 'deploy',
      args: { host: 'box', secret: 'hunter2' },
      target: 'Prod API',
    });

    const [call] = model.calls;
    expect(call.url).toBe('http://phrases.test/v1/chat/completions');
    expect((call.init.headers as Record<string, string>).authorization).toBe('Bearer k');
    const body = JSON.parse(String(call.init.body)) as {
      model: string;
      messages: Array<{ role: string; content: string }>;
    };
    expect(body.model).toBe('small');
    const user = body.messages.find((m) => m.role === 'user')?.content ?? '';
    expect(user).toContain('tool: deploy');
    expect(user).toContain('argument keys: host, secret');
    expect(user).toContain('target: prod api');
    expect(user).not.toContain('hunter2');
    expect(user).not.toContain('box');
  });

  it('holds concurrent asks for one shape to a single request', async () => {
    let release: (value: unknown) => void = () => {};
    const reply = new Promise<unknown>((resolve) => (release = resolve));
    const model = mockModel(reply);
    const { ask } = service({ fetchImpl: model.fetchImpl });

    const both = Promise.all([
      ask('u1', { name: 'render_scad' }),
      ask('u2', { name: 'render_scad' }),
    ]);
    await new Promise((resolve) => setImmediate(resolve));
    release(answer(JSON.stringify(CUBE)));
    const results = await both;

    expect(model.calls).toHaveLength(1);
    expect(results.every((r) => r.ok)).toBe(true);
  });

  it('gives up after the timeout, asks again later, and logs the miss', async () => {
    const model = mockModel(HANGS);
    const { ask, asks } = service({ fetchImpl: model.fetchImpl, timeoutMs: 20 });

    const result = await ask('u1', { name: 'render_scad' });

    expect(result).toEqual({ ok: false, reason: 'timeout' });
    expect(asks[0]).toMatchObject({ ok: false, reason: 'timeout', tool: 'render_scad' });
    expect((await ask('u1', { name: 'render_scad' })).ok).toBe(false);
    expect(model.calls).toHaveLength(2);
  });

  it('does not keep a phrase the model got wrong, and says why', async () => {
    const model = mockModel(answer('I cannot help with that.'));
    const { ask, asks } = service({ fetchImpl: model.fetchImpl });

    expect(await ask('u1', { name: 'render_scad' })).toEqual({ ok: false, reason: 'invalid' });
    expect(asks[0]).toMatchObject({ ok: false, reason: 'invalid' });
    const down = mockModel(new Error('connection refused'));
    const other = service({ fetchImpl: down.fetchImpl });
    expect(await other.ask('u1', { name: 'render_scad' })).toEqual({
      ok: false,
      reason: 'model_error',
    });
  });

  it('rate-limits the asks per user, and never charges a cache hit', async () => {
    const model = mockModel(answer(JSON.stringify(CUBE)));
    const { ask, asks } = service({ fetchImpl: model.fetchImpl, maxPerMinute: 2 });

    expect((await ask('u1', { name: 'a' })).ok).toBe(true);
    expect((await ask('u1', { name: 'b' })).ok).toBe(true);
    expect(await ask('u1', { name: 'a' })).toMatchObject({ ok: true, cached: true });
    expect(await ask('u1', { name: 'c' })).toEqual({ ok: false, reason: 'rate_limited' });
    expect((await ask('u2', { name: 'c' })).ok).toBe(true);
    expect(model.calls).toHaveLength(3);
    expect(asks.map((entry) => entry.ok)).toEqual([true, true, false, true]);
  });

  it('answers disabled without a config, and touches neither the store nor the model', async () => {
    const model = mockModel(answer(JSON.stringify(CUBE)));
    const { ask } = service({ fetchImpl: model.fetchImpl, config: null });

    expect(await ask('u1', { name: 'render_scad' })).toEqual({ ok: false, reason: 'disabled' });
    expect(model.calls).toHaveLength(0);
  });

  it('still answers when the store cannot be read or written', async () => {
    const model = mockModel(answer(JSON.stringify(CUBE)));
    const { ask } = service({
      fetchImpl: model.fetchImpl,
      store: {
        get: async () => {
          throw new Error('disk');
        },
        set: async () => {
          throw new Error('disk');
        },
      },
    });

    expect(await ask('u1', { name: 'render_scad' })).toEqual({
      ok: true,
      phrase: CUBE,
      cached: false,
    });
  });
});

describe('createFilePhraseStore', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'letibot-phrases-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('keeps every phrase asked, in order, for the next process', async () => {
    const file = path.join(dir, 'nested', 'phrases.json');
    const first = createFilePhraseStore(file);
    await first.set('a||', CUBE);
    await first.set('b|x|', { done: 'Did b', running: 'Doing b…' });

    const second = createFilePhraseStore(file);
    expect(await second.get('a||')).toEqual(CUBE);
    expect(await second.get('b|x|')).toEqual({ done: 'Did b', running: 'Doing b…' });
    expect(await second.get('c||')).toBeNull();
    const kept = JSON.parse(await fs.readFile(file, 'utf8')) as { version: number };
    expect(kept.version).toBe(1);
    expect(await fs.readdir(path.dirname(file))).toEqual(['phrases.json']);
  });

  it('starts empty when the file will not parse, and drops entries that are not phrases', async () => {
    const file = path.join(dir, 'phrases.json');
    await fs.writeFile(file, '{ not json', 'utf8');
    const broken = createFilePhraseStore(file);
    expect(await broken.get('a||')).toBeNull();

    await fs.writeFile(
      file,
      JSON.stringify({ version: 1, phrases: { good: CUBE, bad: { done: 1 } } }),
      'utf8',
    );
    const picky = createFilePhraseStore(file);
    expect(await picky.get('good')).toEqual(CUBE);
    expect(await picky.get('bad')).toBeNull();
  });
});

describe('phraseConfigFromEnv', () => {
  it('is disabled unless a URL and a model are both set', () => {
    expect(phraseConfigFromEnv({})).toBeNull();
    expect(phraseConfigFromEnv({ LETIBOT_PHRASE_MODEL_URL: 'http://m:8080' })).toBeNull();
    expect(phraseConfigFromEnv({ LETIBOT_PHRASE_MODEL: 'small' })).toBeNull();
    expect(
      phraseConfigFromEnv({ LETIBOT_PHRASE_MODEL_URL: 'm:8080', LETIBOT_PHRASE_MODEL: 'small' }),
    ).toBeNull();
  });

  it('reads the URL without its trailing slash, the model, and the key when there is one', () => {
    expect(
      phraseConfigFromEnv({
        LETIBOT_PHRASE_MODEL_URL: 'http://m:8080/v1/',
        LETIBOT_PHRASE_MODEL: 'small',
      }),
    ).toEqual({ baseURL: 'http://m:8080/v1', model: 'small' });
    expect(
      phraseConfigFromEnv({
        LETIBOT_PHRASE_MODEL_URL: 'http://m:8080',
        LETIBOT_PHRASE_MODEL: 'small',
        LETIBOT_PHRASE_MODEL_KEY: ' k ',
      }),
    ).toEqual({ baseURL: 'http://m:8080', model: 'small', apiKey: 'k' });
  });
});
