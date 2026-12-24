/**
 * A phrase from the small model for a tool call no template covers. The client's phrase table names
 * eight families of work; anything else reads as `Used <Title>` until a model writes it a sentence.
 * Each shape (the tool, its argument keys, the normalized target) is asked once and remembered, so
 * a run never pays for the same shape twice and a reload never asks at all.
 *
 * Nothing here decides whether a call needs a phrase: the renderer holds the table. The ask is
 * bounded (2 s), rate-limited per user, and every ask is logged with what came back, so the good
 * phrases can be promoted into the table and the model asked for less.
 */
import { promises as fs } from 'fs';
import * as path from 'path';
import { logger } from '@librechat/data-schemas';

/** The two tenses one call reads in: once it settled, and while it runs. */
export type LetibotModelPhrase = { done: string; running: string };

/** A call as the ask sees it: never the argument values, only their keys and the target. */
export type LetibotPhraseCall = {
  name: string;
  args?: unknown;
  target?: string;
};

/** What makes two calls the same shape: the tool, its argument keys, and the target. */
export type LetibotPhraseShape = {
  key: string;
  tool: string;
  argKeys: string[];
  target: string;
};

/** Where a model's phrases are asked from; absent, the service answers `disabled`. */
export type LetibotPhraseConfig = {
  /** An OpenAI-compatible base URL; `/chat/completions` is appended. */
  baseURL: string;
  model: string;
  apiKey?: string;
};

export interface LetibotPhraseStore {
  get(key: string): Promise<LetibotModelPhrase | null>;
  set(key: string, phrase: LetibotModelPhrase): Promise<void>;
}

export type LetibotPhraseFailure =
  | 'disabled'
  | 'rate_limited'
  | 'timeout'
  | 'model_error'
  | 'invalid'
  | 'error';

export type LetibotPhraseResult =
  | { ok: true; phrase: LetibotModelPhrase; cached: boolean }
  | { ok: false; reason: LetibotPhraseFailure };

/** One line of the learning log: what was asked, and what came back. */
export type LetibotPhraseAsk = {
  userId: string;
  tool: string;
  argKeys: string[];
  target: string;
  ok: boolean;
  reason?: LetibotPhraseFailure;
  ms: number;
  phrase?: LetibotModelPhrase;
};

export interface LetibotPhraseDeps {
  config: LetibotPhraseConfig | null;
  store: LetibotPhraseStore;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Model asks per user per minute; cache hits are free. */
  maxPerMinute?: number;
  now?: () => number;
  /** The learning log's sink; tests read it, production writes the logger. */
  onAsk?: (ask: LetibotPhraseAsk) => void;
}

export type LetibotPhraseService = (
  userId: string,
  call: LetibotPhraseCall,
) => Promise<LetibotPhraseResult>;

const DEFAULT_TIMEOUT_MS = 2_000;
const DEFAULT_MAX_PER_MINUTE = 30;
const MAX_TARGET_LENGTH = 64;
const MAX_PHRASE_LENGTH = 80;

const SYSTEM_PROMPT = [
  'You label one tool call for a chat interface.',
  'Answer with JSON only: {"done": "...", "running": "..."}.',
  '"done" is one short past-tense sentence saying what the call did, at most 60 characters.',
  '"running" is the same in present tense and ends with an ellipsis.',
  'Name the target when one is given.',
  'Never mention tool ids, servers or argument names.',
].join(' ');

/** `src/A.rs ` and `./src/a.rs` are one target; a URL drops its query; anything caps at 64. */
export function normalizeTarget(target: string | undefined): string {
  const trimmed = (target ?? '').trim().replace(/^\.\//, '');
  const withoutQuery = trimmed.replace(/^([a-z][a-z0-9+.-]*:\/\/[^\s?]+)\?\S*$/i, '$1');
  const collapsed = withoutQuery.replace(/\s+/g, ' ').replace(/\\/g, '/').toLowerCase();
  return collapsed.slice(0, MAX_TARGET_LENGTH);
}

/** The argument keys of a call, sorted, whether the arguments arrived parsed or as JSON text. */
export function argKeysOf(args: unknown): string[] {
  let value: unknown = args;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return [];
  }
  return Object.keys(value as Record<string, unknown>)
    .filter((key) => key.trim() !== '')
    .sort();
}

/** The shape a call belongs to, and the key the store keeps its phrase under. */
export function phraseShapeOf(call: LetibotPhraseCall): LetibotPhraseShape {
  const tool = call.name.trim().toLowerCase();
  const argKeys = argKeysOf(call.args);
  const target = normalizeTarget(call.target);
  return { key: `${tool}|${argKeys.join(',')}|${target}`, tool, argKeys, target };
}

/** One line of the model's answer, capitalized; empty when it is not one line a row can show. */
function cleanLine(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }
  const line = value.trim().replace(/\s+/g, ' ');
  if (line === '' || line.length > MAX_PHRASE_LENGTH || /["“”]/.test(line)) {
    return '';
  }
  return line.charAt(0).toUpperCase() + line.slice(1);
}

/** The phrase in the model's JSON, or null when either tense is missing or unreadable. */
export function parseModelPhrase(content: unknown): LetibotModelPhrase | null {
  const text = typeof content === 'string' ? content.trim() : '';
  const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start === -1 || end <= start) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
  const done = cleanLine((parsed as { done?: unknown })?.done);
  let running = cleanLine((parsed as { running?: unknown })?.running);
  if (done === '' || running === '') {
    return null;
  }
  if (!/…$/.test(running)) {
    running = `${running.replace(/[.。]+$/, '')}…`;
  }
  return { done, running };
}

/** An in-memory store: one process, gone with it. */
export function createMemoryPhraseStore(): LetibotPhraseStore {
  const phrases = new Map<string, LetibotModelPhrase>();
  return {
    async get(key) {
      return phrases.get(key) ?? null;
    },
    async set(key, phrase) {
      phrases.set(key, phrase);
    },
  };
}

/**
 * A JSON file of every phrase asked so far (`{ "version": 1, "phrases": { key: phrase } }`), written
 * atomically and in order. A file that will not parse starts empty rather than failing the ask.
 */
export function createFilePhraseStore(filePath: string): LetibotPhraseStore {
  let loaded: Promise<Map<string, LetibotModelPhrase>> | null = null;
  let writes: Promise<void> = Promise.resolve();

  const load = (): Promise<Map<string, LetibotModelPhrase>> => {
    if (loaded == null) {
      loaded = fs
        .readFile(filePath, 'utf8')
        .then((text) => {
          const parsed = JSON.parse(text) as { phrases?: unknown };
          const phrases = new Map<string, LetibotModelPhrase>();
          for (const [key, phrase] of Object.entries(
            (parsed?.phrases ?? {}) as Record<string, unknown>,
          )) {
            if (parseModelPhrase(JSON.stringify(phrase)) != null) {
              phrases.set(key, phrase as LetibotModelPhrase);
            }
          }
          return phrases;
        })
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          logger.warn(`[letibot.phrases] phrase cache at ${filePath} not read: ${message}`);
          return new Map();
        });
    }
    return loaded;
  };

  const flush = (phrases: Map<string, LetibotModelPhrase>): Promise<void> => {
    const body = `${JSON.stringify({ version: 1, phrases: Object.fromEntries(phrases) }, null, 2)}\n`;
    const temp = `${filePath}.${process.pid}.tmp`;
    return fs
      .mkdir(path.dirname(filePath), { recursive: true })
      .then(() => fs.writeFile(temp, body, 'utf8'))
      .then(() => fs.rename(temp, filePath));
  };

  return {
    async get(key) {
      return (await load()).get(key) ?? null;
    },
    async set(key, phrase) {
      writes = writes.then(async () => {
        const phrases = await load();
        phrases.set(key, phrase);
        await flush(phrases);
      });
      await writes;
    },
  };
}

/** The config from the environment; null (so, disabled) unless URL and model are both set. */
export function phraseConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): LetibotPhraseConfig | null {
  const baseURL = (env.LETIBOT_PHRASE_MODEL_URL ?? '').trim().replace(/\/+$/, '');
  const model = (env.LETIBOT_PHRASE_MODEL ?? '').trim();
  const apiKey = (env.LETIBOT_PHRASE_MODEL_KEY ?? '').trim();
  if (!/^https?:\/\//i.test(baseURL) || model === '') {
    return null;
  }
  return { baseURL, model, ...(apiKey ? { apiKey } : {}) };
}

/** Per user, the model asks of the last minute; a cache hit never counts. */
function createRateLimiter(now: () => number, maxPerMinute: number) {
  const asks = new Map<string, number[]>();
  return {
    /** Whether one more ask fits now; when it does, it is counted. */
    take(userId: string): boolean {
      const time = now();
      const recent = (asks.get(userId) ?? []).filter((at) => time - at < 60_000);
      if (recent.length >= maxPerMinute) {
        asks.set(userId, recent);
        return false;
      }
      recent.push(time);
      asks.set(userId, recent);
      return true;
    },
  };
}

/** The service: one call per call-to-label, answered from the store first and the model after. */
export function createPhraseService(deps: LetibotPhraseDeps): LetibotPhraseService {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now = deps.now ?? (() => Date.now());
  const limiter = createRateLimiter(now, deps.maxPerMinute ?? DEFAULT_MAX_PER_MINUTE);
  const onAsk =
    deps.onAsk ?? ((ask: LetibotPhraseAsk) => logger.info('[letibot.phrases] asked', ask));
  /** One model request per shape at a time: a run that repeats a shape mid-ask waits on it. */
  const inFlight = new Map<string, Promise<LetibotPhraseResult>>();

  const askModel = async (
    userId: string,
    shape: LetibotPhraseShape,
    started: number,
  ): Promise<LetibotPhraseResult> => {
    const config = deps.config;
    if (config == null) {
      return { ok: false, reason: 'disabled' };
    }
    /** The shape's line in the learning log, with how the ask ended. */
    const note = (
      end: { ok: false; reason: LetibotPhraseFailure } | { ok: true; phrase: LetibotModelPhrase },
    ) =>
      onAsk({
        userId,
        tool: shape.tool,
        argKeys: shape.argKeys,
        target: shape.target,
        ...end,
        ms: now() - started,
      });
    if (!limiter.take(userId)) {
      const result = { ok: false, reason: 'rate_limited' } as const;
      note(result);
      return result;
    }
    const user = [
      `tool: ${shape.tool}`,
      ...(shape.argKeys.length > 0 ? [`argument keys: ${shape.argKeys.join(', ')}`] : []),
      ...(shape.target ? [`target: ${shape.target}`] : []),
    ].join('\n');
    const signal = AbortSignal.timeout(timeoutMs);
    let content: unknown;
    try {
      const response = await fetchImpl(`${config.baseURL.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: config.model,
          temperature: 0,
          max_tokens: 120,
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: user },
          ],
        }),
        signal,
      });
      const data = (await response.json().catch(() => null)) as {
        choices?: Array<{ message?: { content?: unknown } }>;
      } | null;
      content = data?.choices?.[0]?.message?.content;
    } catch {
      const result = { ok: false, reason: signal.aborted ? 'timeout' : 'model_error' } as const;
      note(result);
      return result;
    }
    const phrase = parseModelPhrase(content);
    if (phrase == null) {
      const result = { ok: false, reason: 'invalid' } as const;
      note(result);
      return result;
    }
    try {
      await deps.store.set(shape.key, phrase);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn(`[letibot.phrases] phrase cache write failed: ${message}`);
    }
    note({ ok: true, phrase });
    return { ok: true, phrase, cached: false };
  };

  return async (userId, call) => {
    const shape = phraseShapeOf(call);
    if (deps.config == null) {
      return { ok: false, reason: 'disabled' };
    }
    let cached: LetibotModelPhrase | null = null;
    try {
      cached = await deps.store.get(shape.key);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn(`[letibot.phrases] phrase cache read failed: ${message}`);
    }
    if (cached != null) {
      return { ok: true, phrase: cached, cached: true };
    }
    const pending = inFlight.get(shape.key);
    if (pending != null) {
      return pending;
    }
    const request = askModel(userId, shape, now()).finally(() => inFlight.delete(shape.key));
    inFlight.set(shape.key, request);
    return request;
  };
}
