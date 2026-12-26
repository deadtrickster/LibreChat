/**
 * The session's turn as head-api serves it: stop the running turn, and read its state and the
 * latest notice the provider raised. Closing the completion stream does not stop a letibot
 * session's turn; `POST /sessions/{model}/interrupt` does, and the open stream then ends itself.
 */
import type { LetibotNotice, LetibotSessionStatus } from 'librechat-data-provider';
import type { LetibotHeadDeps, LetibotHeadFailure, LetibotHeadRequest } from './head';
import { headCall, headError, present, resolveHeadTarget } from './head';

/** On success, whether head-api had a turn to stop; its `turn_id` when it named one. */
export type LetibotInterruptResult =
  | { ok: true; interrupting: boolean; turnId: string | null }
  | LetibotHeadFailure;

export type LetibotStatusResult = { ok: true; status: LetibotSessionStatus } | LetibotHeadFailure;

export interface LetibotStatusRequest extends LetibotHeadRequest {
  model: string;
}

export interface LetibotInterruptRequest extends LetibotHeadRequest {
  /** The conversation's model id: the session. */
  model?: string;
  /** Instead of the model, the user's conversation with that session. */
  conversationId?: string;
}

export interface LetibotInterruptDeps extends LetibotHeadDeps {
  /** The user's conversation by id, for a stop that names the chat and not the session. */
  findConversation?: (
    userId: string,
    conversationId: string,
  ) => Promise<{ endpoint: string; model: string } | null>;
}

const MAX_MODEL_LENGTH = 512;
/** The stop is waited for with a spinner on the button: a hung head-api must not hold it long. */
export const LETIBOT_INTERRUPT_TIMEOUT_MS = 5_000;

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

const finite = (value: unknown): number => (Number.isFinite(value) ? (value as number) : 0);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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

const sessionUrl = (baseURL: string, model: string, route: 'interrupt' | 'status'): string =>
  `${baseURL}/sessions/${encodeURIComponent(model)}/${route}`;

/**
 * Stop the session's running turn. head-api answers 202 with the `turn_id` it is stopping, or 200
 * when there was none to stop; 404 names a session it does not know, which the client shows.
 */
export async function interruptLetibotSession(
  deps: LetibotInterruptDeps,
  request: LetibotInterruptRequest,
): Promise<LetibotInterruptResult> {
  let { endpoint, model } = request;
  if (!present(model) && present(request.conversationId)) {
    if (!deps.findConversation) {
      return { ok: false, status: 400, error: 'model is required' };
    }
    const conversation = await deps.findConversation(request.userId, request.conversationId);
    if (!conversation) {
      return { ok: false, status: 404, error: 'unknown_conversation' };
    }
    endpoint = conversation.endpoint;
    model = conversation.model;
  }
  const targetRequest = { ...request, endpoint, model };
  if (!present(model) || model.length > MAX_MODEL_LENGTH) {
    return { ok: false, status: 400, error: 'model is required' };
  }
  const target = await resolveHeadTarget(deps, targetRequest);
  if (!target.ok) {
    return target;
  }
  const answer = await headCall(
    deps,
    target.apiKey,
    sessionUrl(target.baseURL, model, 'interrupt'),
    { method: 'POST' },
    LETIBOT_INTERRUPT_TIMEOUT_MS,
  );
  if (answer === null) {
    return { ok: false, status: 502, error: 'letibot head-api is unreachable' };
  }
  if (answer.status === 202 || answer.status === 200) {
    const record = isRecord(answer.data) ? answer.data : {};
    return {
      ok: true,
      interrupting: record.interrupting === true,
      turnId: present(record.turn_id) ? record.turn_id.trim() : null,
    };
  }
  return {
    ok: false,
    status: answer.status === 404 || answer.status === 401 ? answer.status : 502,
    error: headError(answer.data, 'letibot head-api could not stop the session'),
  };
}

/** The session's state and its latest unresolved notice, as the banner above the composer reads it. */
export async function fetchLetibotSessionStatus(
  deps: LetibotHeadDeps,
  request: LetibotStatusRequest,
): Promise<LetibotStatusResult> {
  const model = request.model;
  if (!present(model) || model.length > MAX_MODEL_LENGTH) {
    return { ok: false, status: 400, error: 'model is required' };
  }
  const target = await resolveHeadTarget(deps, request);
  if (!target.ok) {
    return target;
  }
  const answer = await headCall(deps, target.apiKey, sessionUrl(target.baseURL, model, 'status'), {
    method: 'GET',
  });
  if (answer === null) {
    return { ok: false, status: 502, error: 'letibot head-api is unreachable' };
  }
  if (answer.status !== 200) {
    return {
      ok: false,
      status: answer.status === 404 || answer.status === 401 ? answer.status : 502,
      error: headError(answer.data, 'letibot head-api could not read the session'),
    };
  }
  return { ok: true, status: parseStatus(answer.data) };
}
