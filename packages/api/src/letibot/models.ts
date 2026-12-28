/**
 * The session half behind the model and mode chips and the status bar: the LLMs a letibot session
 * can run, switching one, switching its mode, and what the session is doing. Every call goes to
 * head-api's `/sessions/{session}/…` with the requesting user's own stored key, as the cards do.
 *
 * In LibreChat the conversation's `model` is the session (`artifacts@box1`); the LLM it runs
 * (`provider/model`) is a different thing, and is what the chip shows.
 */
import type {
  LetibotContext,
  LetibotModeOption,
  LetibotModelOption,
  LetibotModelWhen,
  LetibotPriority,
  LetibotProgress,
  LetibotProgressPhase,
  LetibotSessionState,
  LetibotStatusResponse,
  LetibotLastTurn,
} from 'librechat-data-provider';
import type { HeadAnswer as LetibotHeadAnswer, LetibotHeadDeps, LetibotHeadFailure } from './head';
import type { LetibotCardsRequest } from './cards';
import { headCall, headError, present, resolveHeadTarget } from './head';

type Failure = LetibotHeadFailure;

export type LetibotModelsResult =
  | { ok: true; current: string; models: LetibotModelOption[] }
  | Failure;

/**
 * A refusal the menu acts on beyond its sentence: `window_too_small` names both counts, so the
 * chip can say the fix is a fold and not a retry (R705).
 */
export type LetibotRefusal = Failure & {
  code?: string;
  resident?: number;
  window?: number;
};

export type LetibotModelSwitchResult =
  | { ok: true; current: string; applies: LetibotModelWhen }
  | LetibotRefusal;

/** head-api answers 200 when the mode is set and 202 when it raised a consent card instead. */
export type LetibotModeResult =
  | { ok: true; status: 200; mode: string }
  | { ok: true; status: 202; pendingCard: string }
  | Failure;

export type LetibotStatusReadResult = { ok: true; status: LetibotStatusResponse } | Failure;

/** The permission points a session can stand at, and where it stands now. */
export type LetibotModesResult =
  | { ok: true; modes: LetibotModeOption[]; current: string }
  | Failure;

export interface LetibotModelSwitchRequest extends LetibotCardsRequest {
  /** The LLM to switch the session to. */
  llm: string;
  /** `now` or `turn_end`; anything else is refused, and omitted means the turn end. */
  when?: string;
}

export interface LetibotModeRequest extends LetibotCardsRequest {
  mode: string;
}

export interface LetibotVisibilityRequest extends LetibotCardsRequest {
  /** Whether this chat's page is in front of a person right now. */
  visible: boolean;
}

export type LetibotVisibilityResult = { ok: true; visible: boolean } | Failure;

const MAX_MODEL_LENGTH = 512;
/** A visibility report is a background ping: a head-api that hangs must not hold it open. */
export const LETIBOT_VISIBILITY_TIMEOUT_MS = 5_000;
/** head-api's refusals the browser acts on; any other status is head-api failing, not the request. */
const REFUSED_STATUSES = new Set([400, 401, 403, 404, 409]);

const isWhen = (value: unknown): value is LetibotModelWhen =>
  value === 'now' || value === 'turn_end';
const isState = (value: unknown): value is LetibotSessionState =>
  value === 'running' || value === 'asking' || value === 'idle' || value === 'stopped';

const UNREACHABLE: Failure = { ok: false, status: 502, error: 'letibot head-api is unreachable' };

function rowOf(data: unknown): Record<string, unknown> {
  return typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function text(value: unknown): string {
  return present(value) ? value.trim() : '';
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
  const target = await resolveHeadTarget(deps, {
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

/**
 * A refusal with the code and the counts it carries, beside the sentence: head-api answers a
 * refused switch as `409 {"error":{"code":"window_too_small","resident":…,"window":…,
 * "message":"…"}}`, and the menu needs the code to tell a fold from a retry.
 */
function refusedWithCode(answer: LetibotHeadAnswer, fallback: string): LetibotRefusal {
  const failure = refused(answer, fallback);
  const row = rowOf(rowOf(answer.data).error);
  const code = text(row.code);
  const resident = count(row.resident);
  const target = count(row.window);
  return {
    ...failure,
    ...(code !== '' ? { code } : {}),
    ...(resident != null ? { resident } : {}),
    ...(target != null ? { window: target } : {}),
  };
}

/** The words a model row may say a door it cannot reach right now with. */
const DOWN_STATES = new Set(['unavailable', 'down', 'unreachable', 'offline']);
/** head-api also says a down door in its label, for clients that read only the label. */
const DOWN_SUFFIX = / \(down\)$/;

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
      const state = text(entry.state).toLowerCase();
      /* A retired door is not a choice at all; one that is down is still shown, marked. */
      if (!id || entry.retired === true || state === 'retired') {
        return [];
      }
      const down = entry.available === false || DOWN_STATES.has(state);
      const provider = text(entry.provider);
      return [
        {
          id,
          label: (down ? text(entry.label).replace(DOWN_SUFFIX, '') : text(entry.label)) || id,
          window: count(entry.window),
          hosting: entry.hosting === 'cloud' ? ('cloud' as const) : ('self' as const),
          ...(provider ? { provider } : {}),
          ...(down ? { available: false } : {}),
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

/**
 * The `priority` row, with its gaps filled. A session nobody has touched is `auto`, and `auto` has
 * no `effective`: what the queue does next is a reading of who is looking, not a stored fact, so an
 * answer for it would be a guess about a moment that has already passed.
 */
export function parseLetibotPriority(value: unknown): LetibotPriority {
  const row = rowOf(value);
  const set = row.set === 'interactive' || row.set === 'background' ? row.set : 'auto';
  const effective =
    row.effective === 'interactive' || row.effective === 'batch' ? row.effective : null;
  return { set, effective: set === 'auto' ? null : effective };
}

/**
 * A status row with its gaps filled: no state is idle, and a session that has measured nothing
 * reads as zeros. `ctx` is head-api's row; an older answer with the flat `context_tokens` and
 * `context_window` pair fills the same shape, so the bar draws either way.
 */
export function parseLetibotStatus(data: unknown): LetibotStatusResponse {
  const row = rowOf(data);
  const ctx = rowOf(row.ctx);
  const flatResident = count(row.context_tokens);
  const flatWindow = count(row.context_window);
  const ctxRow: LetibotContext = {
    resident: count(ctx.resident) ?? flatResident ?? 0,
    window: count(ctx.window) ?? flatWindow ?? 0,
    cached_pct: count(ctx.cached_pct) ?? 0,
  };
  return {
    model: text(row.model),
    llm: text(row.llm),
    state: isState(row.state) ? row.state : 'idle',
    mode: text(row.mode),
    notice: row.notice ?? null,
    ctx: ctxRow,
    turn_id: present(row.turn_id) ? row.turn_id.trim() : null,
    priority: parseLetibotPriority(row.priority),
    progress: parseLetibotProgress(row.progress),
    last_turn: parseLetibotLastTurn(row.last_turn),
  };
}

/** The `last_turn` row, or null when head-api sends none or none of its figures is a number. */
export function parseLetibotLastTurn(value: unknown): LetibotLastTurn | null {
  const row = rowOf(value);
  const figure = (v: unknown) => {
    const n = count(v);
    return n != null && n >= 0 ? n : null;
  };
  const turn: LetibotLastTurn = {
    tok_per_s: figure(row.tok_per_s),
    duration_ms: figure(row.duration_ms),
    out_tokens: figure(row.out_tokens),
  };
  return turn.tok_per_s == null && turn.duration_ms == null && turn.out_tokens == null
    ? null
    : turn;
}

const PROGRESS_PHASES: readonly LetibotProgressPhase[] = [
  'queued',
  'seat',
  'prefill',
  'thinking',
  'tool',
  'writing',
];

/** The `progress` row, or null for a head-api that sends none or a phase this fork cannot draw. */
export function parseLetibotProgress(value: unknown): LetibotProgress | null {
  const row = rowOf(value);
  const phase = PROGRESS_PHASES.find((word) => word === row.phase);
  if (phase == null) {
    return null;
  }
  const prefillRow = row.prefill == null ? null : rowOf(row.prefill);
  const total = prefillRow ? count(prefillRow.total) : undefined;
  const prefill =
    prefillRow != null && total != null && total > 0
      ? {
          total,
          cache: count(prefillRow.cache) ?? 0,
          processed: Math.min(count(prefillRow.processed) ?? 0, total),
          time_ms: count(prefillRow.time_ms) ?? 0,
          estimated: prefillRow.estimated === true,
        }
      : null;
  const toolRow = row.tool == null ? null : rowOf(row.tool);
  const toolName = toolRow ? text(toolRow.name) : '';
  return {
    phase,
    since_ms: count(row.since_ms) ?? null,
    ahead: count(row.ahead) ?? null,
    prefill,
    tool: toolName !== '' ? { name: toolName, label: text(toolRow?.label) || toolName } : null,
  };
}

/** A mode row without a name is not a mode; its `about` may be missing, and reads as nothing. */
export function parseLetibotModes(data: unknown): {
  modes: LetibotModeOption[];
  current: string;
} {
  const row = rowOf(data);
  const list = Array.isArray(row.modes) ? row.modes : [];
  return {
    current: text(row.current),
    modes: list.flatMap((value) => {
      const entry = rowOf(value);
      const mode = text(entry.mode);
      if (mode === '') {
        return [];
      }
      return [{ mode, about: text(entry.about) }];
    }),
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
    /* The session in the path and in the body, the LLM it should run, and when: `model` alone
     * would name the target where head-api reads `llm`. */
    body: { model: session, llm, when },
  });
  if (answer === null) {
    return UNREACHABLE;
  }
  if (answer.status !== 200) {
    return refusedWithCode(answer, 'letibot head-api could not switch the model');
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

/** The permission points a session can stand at, narrowest first, and the point it stands at. */
export async function fetchLetibotModes(
  deps: LetibotHeadDeps,
  request: LetibotCardsRequest,
): Promise<LetibotModesResult> {
  const target = await resolveSession(deps, request);
  if (!target.ok) {
    return target;
  }
  const answer = await headCall(deps, target.apiKey, sessionUrl(target, 'modes'), {
    method: 'GET',
  });
  if (answer === null) {
    return UNREACHABLE;
  }
  if (answer.status !== 200) {
    return refused(answer, 'letibot head-api could not list modes');
  }
  return { ok: true, ...parseLetibotModes(answer.data) };
}

/** What the session is doing, which LLM it runs and how full its context is. */
export async function fetchLetibotStatus(
  deps: LetibotHeadDeps,
  request: LetibotCardsRequest,
): Promise<LetibotStatusReadResult> {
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

/**
 * Tell the session whether a person has this chat in sight. head-api keeps a session interactive
 * while a head reports it visible, plus a grace after the last positive sign, so the report that
 * matters is the one that says the person left: that is what drops its calls to the back of the
 * queue. Owner-only like the rest of the session routes, and answered with the same word back.
 */
export async function setLetibotVisibility(
  deps: LetibotHeadDeps,
  request: LetibotVisibilityRequest,
): Promise<LetibotVisibilityResult> {
  const target = await resolveSession(deps, request);
  if (!target.ok) {
    return target;
  }
  const answer = await headCall(
    deps,
    target.apiKey,
    sessionUrl(target, 'visibility'),
    { method: 'POST', body: { visible: request.visible } },
    LETIBOT_VISIBILITY_TIMEOUT_MS,
  );
  if (answer === null) {
    return UNREACHABLE;
  }
  if (answer.status !== 200) {
    return refused(answer, 'letibot head-api could not record whether the chat is in sight');
  }
  const row = rowOf(answer.data);
  return { ok: true, visible: row.visible === undefined ? request.visible : row.visible === true };
}
