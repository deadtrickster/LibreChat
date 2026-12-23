/**
 * The session half behind the model and mode chips and the status bar: the LLMs a letibot session
 * can run, switching one, switching its mode, and what the session is doing. Every call goes to
 * head-api's `/sessions/{session}/…` with the requesting user's own stored key, as the cards do.
 *
 * In LibreChat the conversation's `model` is the session (`artifacts@box1`); the LLM it runs
 * (`provider/model`) is a different thing, and is what the chip shows.
 */
import type {
  LetibotModelOption,
  LetibotModelWhen,
  LetibotSessionState,
  LetibotStatusResponse,
} from 'librechat-data-provider';
import type {
  LetibotCardFailure,
  LetibotCardsRequest,
  LetibotHeadAnswer,
  LetibotHeadDeps,
} from './cards';
import { headCall, headError, present, resolveTarget } from './cards';

type Failure = LetibotCardFailure;

export type LetibotModelsResult =
  | { ok: true; current: string; models: LetibotModelOption[] }
  | Failure;

export type LetibotModelSwitchResult =
  | { ok: true; current: string; applies: LetibotModelWhen }
  | Failure;

/** head-api answers 200 when the mode is set and 202 when it raised a consent card instead. */
export type LetibotModeResult =
  | { ok: true; status: 200; mode: string }
  | { ok: true; status: 202; pendingCard: string }
  | Failure;

export type LetibotStatusResult = { ok: true; status: LetibotStatusResponse } | Failure;

export interface LetibotModelSwitchRequest extends LetibotCardsRequest {
  /** The LLM to switch the session to. */
  llm: string;
  /** `now` or `turn_end`; anything else is refused, and omitted means the turn end. */
  when?: string;
}

export interface LetibotModeRequest extends LetibotCardsRequest {
  mode: string;
}

const MAX_MODEL_LENGTH = 512;
/** head-api's refusals the browser acts on; any other status is head-api failing, not the request. */
const REFUSED_STATUSES = new Set([400, 401, 403, 404, 409]);

const isWhen = (value: unknown): value is LetibotModelWhen =>
  value === 'now' || value === 'turn_end';
const isState = (value: unknown): value is LetibotSessionState =>
  value === 'running' || value === 'asking' || value === 'idle';

const UNREACHABLE: Failure = { ok: false, status: 502, error: 'letibot head-api is unreachable' };

function rowOf(data: unknown): Record<string, unknown> {
  return typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
}

/** A notice of the version this fork reads; anything else is no notice rather than a wrong one. */
export function parseLetibotNotice(value: unknown): LetibotNotice | null {
  if (!isRecord(value) || value.version !== 1 || !present(value.text)) {
    return null;
  }
  return {
    version: 1,
    level: value.level === 'warn' || value.level === 'error' ? value.level : 'info',
    kind: text(value.code) || text(value.kind),
    text: value.text.trim(),
    since_ms: finite(value.since_ms),
    model: text(value.model),
    follow: parseNoticeFollow(value.follow),
  };
}

/** The route head-api names on a `turn_continues` notice, or null when the notice names none. */
function parseNoticeFollow(value: unknown): LetibotNotice['follow'] {
  if (!isRecord(value) || !present(value.method) || !present(value.path)) {
    return null;
  }
  return {
    method: value.method.trim(),
    path: value.path.trim(),
    body: isRecord(value.body) ? value.body : {},
  };
}

function parseStatus(data: unknown): LetibotSessionStatus {
  const record = isRecord(data) ? data : {};
  /* head-api's measurement is the `ctx` row; the flat pair is what an older answer carries. */
  const ctx = isRecord(record.ctx) ? record.ctx : {};
  const resident = ctx.resident ?? record.context_tokens;
  const window = ctx.window ?? record.context_window;
  return {
    model: text(record.model),
    llm: text(record.llm),
    state:
      record.state === 'running' || record.state === 'asking' || record.state === 'stopped'
        ? record.state
        : 'idle',
    notice: parseLetibotNotice(record.notice),
    context_tokens: finite(resident),
    context_window: finite(window),
  };
}

/** The session model, trimmed, or '' when head-api could not be asked for one. */
export function sessionModel(value: unknown): string {
  const model = text(value);
  return model.length > MAX_MODEL_LENGTH ? '' : model;
}

type Target = { ok: true; session: string; baseURL: string; apiKey: string } | Failure;

async function resolveSession(
  deps: LetibotHeadDeps,
  request: LetibotCardsRequest,
): Promise<Target> {
  const session = sessionModel(request.model);
  if (!session) {
    return { ok: false, status: 400, error: 'model is required' };
  }
  const target = await resolveTarget(deps, {
    appConfig: request.appConfig,
    userId: request.userId,
    endpoint: request.endpoint,
  });
  return target.ok ? { ok: true, session, baseURL: target.baseURL, apiKey: target.apiKey } : target;
}

function sessionUrl(target: Extract<Target, { ok: true }>, route: string): string {
  return `${target.baseURL}/sessions/${encodeURIComponent(target.session)}/${route}`;
}

function refused(answer: LetibotHeadAnswer, fallback: string): Failure {
  return {
    ok: false,
    status: REFUSED_STATUSES.has(answer.status) ? answer.status : 502,
    error: headError(answer.data, fallback),
  };
}

/** A model row without an id is not a model; a missing label, window or hosting has a default. */
export function parseLetibotModels(data: unknown): {
  current: string;
  models: LetibotModelOption[];
} {
  const row = rowOf(data);
  const list = Array.isArray(row.models) ? row.models : [];
  return {
    current: text(row.current),
    models: list.flatMap((value) => {
      const entry = rowOf(value);
      const id = text(entry.id);
      if (!id) {
        return [];
      }
      return [
        {
          id,
          label: text(entry.label) || id,
          window: count(entry.window),
          hosting: entry.hosting === 'cloud' ? ('cloud' as const) : ('self' as const),
        },
      ];
    }),
  };
}

/** What a switch answers; a `when` head-api does not name reads as the one that was asked for. */
export function parseLetibotModelSwitch(
  data: unknown,
  asked: LetibotModelWhen,
): { current: string; applies: LetibotModelWhen } {
  const row = rowOf(data);
  return { current: text(row.current), applies: row.applies === 'now' ? 'now' : asked };
}

/** A status row with its gaps filled: no state is idle, and what is missing is null. */
export function parseLetibotStatus(data: unknown): LetibotStatusResponse {
  const row = rowOf(data);
  return {
    model: text(row.model),
    llm: text(row.llm),
    state: isState(row.state) ? row.state : 'idle',
    notice: row.notice ?? null,
    context_tokens: count(row.context_tokens),
    context_window: count(row.context_window),
  };
}

/** The LLMs the session can run and the one it runs now. */
export async function fetchLetibotModels(
  deps: LetibotHeadDeps,
  request: LetibotCardsRequest,
): Promise<LetibotModelsResult> {
  const target = await resolveSession(deps, request);
  if (!target.ok) {
    return target;
  }
  const answer = await headCall(deps, target.apiKey, sessionUrl(target, 'models'), {
    method: 'GET',
  });
  if (answer === null) {
    return UNREACHABLE;
  }
  if (answer.status !== 200) {
    return refused(answer, 'letibot head-api could not list models');
  }
  return { ok: true, ...parseLetibotModels(answer.data) };
}

/**
 * Switch the session's LLM, now or once the turn in flight ends. head-api's 400 `unknown_model`
 * passes through so the menu can say which pick it did not take.
 */
export async function switchLetibotModel(
  deps: LetibotHeadDeps,
  request: LetibotModelSwitchRequest,
): Promise<LetibotModelSwitchResult> {
  const session = sessionModel(request.model);
  if (!session) {
    return { ok: false, status: 400, error: 'model is required' };
  }
  const when = text(request.when) || 'turn_end';
  if (!isWhen(when)) {
    return { ok: false, status: 400, error: 'when must be now or turn_end' };
  }
  const llm = text(request.llm);
  if (!llm || llm.length > MAX_MODEL_LENGTH) {
    return { ok: false, status: 400, error: 'llm is required' };
  }
  const target = await resolveSession(deps, request);
  if (!target.ok) {
    return target;
  }
  const answer = await headCall(deps, target.apiKey, sessionUrl(target, 'model'), {
    method: 'POST',
    body: { model: llm, when },
  });
  if (answer === null) {
    return UNREACHABLE;
  }
  if (answer.status !== 200) {
    return refused(answer, 'letibot head-api could not switch the model');
  }
  return { ok: true, ...parseLetibotModelSwitch(answer.data, when) };
}

/**
 * Set the session's mode. A mode that needs consent comes back 202 with the id of the card it
 * raised: the card is answered by an act on it, never by a message in the composer.
 */
export async function setLetibotMode(
  deps: LetibotHeadDeps,
  request: LetibotModeRequest,
): Promise<LetibotModeResult> {
  const session = sessionModel(request.model);
  if (!session) {
    return { ok: false, status: 400, error: 'model is required' };
  }
  const mode = text(request.mode);
  if (!mode || mode.length > MAX_MODEL_LENGTH) {
    return { ok: false, status: 400, error: 'mode is required' };
  }
  const target = await resolveSession(deps, request);
  if (!target.ok) {
    return target;
  }
  const answer = await headCall(deps, target.apiKey, sessionUrl(target, 'mode'), {
    method: 'POST',
    body: { mode },
  });
  if (answer === null) {
    return UNREACHABLE;
  }
  if (answer.status === 200) {
    return { ok: true, status: 200, mode: text(rowOf(answer.data).mode) || mode };
  }
  if (answer.status === 202) {
    return { ok: true, status: 202, pendingCard: text(rowOf(answer.data).pending_card) };
  }
  return refused(answer, 'letibot head-api could not set the mode');
}

/** What the session is doing, which LLM it runs and how full its context is. */
export async function fetchLetibotStatus(
  deps: LetibotHeadDeps,
  request: LetibotCardsRequest,
): Promise<LetibotStatusResult> {
  const target = await resolveSession(deps, request);
  if (!target.ok) {
    return target;
  }
  const answer = await headCall(deps, target.apiKey, sessionUrl(target, 'status'), {
    method: 'GET',
  });
  if (answer === null) {
    return UNREACHABLE;
  }
  if (answer.status !== 200) {
    return refused(answer, 'letibot head-api could not read the status');
  }
  return { ok: true, status: parseLetibotStatus(answer.data) };
}
