/**
 * Session verbs: what a chat may explicitly run on its letibot session, and one line of it run.
 *
 * A verb is never parsed out of a typed message (R683): the client asks head-api what the session
 * offers, the user picks one, and this route posts exactly that one line with the requesting
 * user's own key. A run answers with the daemon's own sentence in `text`, and `ok: false` is the
 * daemon declining — which is an answer, not an HTTP failure.
 */
import type { AppConfig } from '@librechat/data-schemas';
import type { LetibotHeadAnswer, LetibotHeadDeps, LetibotRefusal } from './target';
import {
  isPresent,
  letibotHeadCall as headCall,
  MAX_MODEL_LENGTH,
  resolveLetibotTarget as resolveTarget,
} from './target';

/** One verb head-api lists a chat as allowed to run, as `GET {baseURL}/sessions/{model}/verbs`
 * answers it: the word, the arguments it takes (`''` when it takes none) and the one-line about. */
export type LetibotVerb = { verb: string; args: string; about: string };

/** A refusal with a code the client can name and a sentence it can show. */
export type LetibotVerbFailure = { ok: false; status: number; code: string; message: string };

export type LetibotVerbsResult = { ok: true; verbs: LetibotVerb[] } | LetibotVerbFailure;

/** One verb run: which verb head-api read off the line, whether the daemon took it, and its text. */
export type LetibotVerbRun = { verb: string; ok: boolean; text: string };

export type LetibotVerbRunResult = { ok: true; run: LetibotVerbRun } | LetibotVerbFailure;

export interface LetibotVerbRequest {
  appConfig?: AppConfig | null;
  userId: string;
  endpoint: string;
  model: string;
}

export interface LetibotRunVerbRequest extends LetibotVerbRequest {
  /** The whole line as head-api takes it: `/effort low`. */
  line: string;
}

/** A verb line is one command line; nothing longer and nothing multi-line is one. */
const MAX_LINE_LENGTH = 512;

function failure(status: number, code: string, message: string): LetibotVerbFailure {
  return { ok: false, status, code, message };
}

/** Our own refusal to reach the head: `no_user_key` is a code, anything else is a sentence. */
function targetFailure(refusal: LetibotRefusal): LetibotVerbFailure {
  const code = /^[a-z][a-z_]*$/.test(refusal.error) ? refusal.error : 'bad_request';
  return failure(refusal.status, code, refusal.error);
}

/** The code head-api's status carries, when its body does not spell one out. */
const CODE_BY_STATUS: Record<number, string> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'not_owner',
  404: 'unknown_session',
  409: 'conflict',
};

/** head-api's `{"error":{"code":"…","message":"…"}}`, or its `{"error":"…"}`, or its status. */
export function headFailure(status: number, data: unknown): LetibotVerbFailure {
  const error = (data as { error?: unknown } | null)?.error;
  const code = (error as { code?: unknown } | null)?.code;
  const message = (error as { message?: unknown } | null)?.message;
  return failure(
    status,
    typeof code === 'string' && code.trim()
      ? code.trim()
      : (CODE_BY_STATUS[status] ?? 'head_failed'),
    sentenceOf(status, message, error),
  );
}

/** The refusal's sentence: head-api's message, its bare error word, or the status alone. */
function sentenceOf(status: number, message: unknown, error: unknown): string {
  if (isPresent(message)) {
    return message.trim();
  }
  if (isPresent(error)) {
    return error.trim();
  }
  return `head-api answered ${status}`;
}

function parseVerb(value: unknown): LetibotVerb | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const verb = value as Record<string, unknown>;
  if (!isPresent(verb.verb)) {
    return null;
  }
  return {
    verb: verb.verb.trim(),
    args: isPresent(verb.args) ? verb.args : '',
    about: isPresent(verb.about) ? verb.about : '',
  };
}

function parseVerbs(data: unknown): LetibotVerb[] {
  const list = (data as { verbs?: unknown } | null)?.verbs;
  if (!Array.isArray(list)) {
    return [];
  }
  return list.map(parseVerb).filter((verb): verb is LetibotVerb => verb !== null);
}

/** The verbs this session's chat may run, head-side ones first, exactly as head-api lists them. */
export async function fetchLetibotVerbs(
  deps: LetibotHeadDeps,
  request: LetibotVerbRequest,
): Promise<LetibotVerbsResult> {
  const { model } = request;
  if (!isPresent(model) || model.length > MAX_MODEL_LENGTH) {
    return failure(400, 'model_required', 'model is required');
  }
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return targetFailure(target);
  }
  const url = `${target.baseURL}/sessions/${encodeURIComponent(model)}/verbs`;
  const answer = await headCall(deps, target.apiKey, url, { method: 'GET' });
  if (answer === null) {
    return failure(502, 'head_unreachable', 'letibot head-api is unreachable');
  }
  if (answer.status !== 200) {
    return headFailure(answer.status, answer.data);
  }
  return { ok: true, verbs: parseVerbs(answer.data) };
}

/**
 * Run one verb line on the session. A line is the whole command as head-api takes it, never a
 * chat message: the client sends only what the user picked, and head-api answers with the
 * daemon's own text.
 */
export async function runLetibotVerb(
  deps: LetibotHeadDeps,
  request: LetibotRunVerbRequest,
): Promise<LetibotVerbRunResult> {
  const { model, line } = request;
  if (!isPresent(model) || model.length > MAX_MODEL_LENGTH) {
    return failure(400, 'model_required', 'model is required');
  }
  if (!isPresent(line)) {
    return failure(400, 'line_required', 'a verb line is required');
  }
  const trimmed = line.trim();
  if (trimmed.length > MAX_LINE_LENGTH || /[\r\n]/.test(trimmed)) {
    return failure(400, 'line_invalid', 'a verb line is one short line');
  }
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return targetFailure(target);
  }
  const url = `${target.baseURL}/sessions/${encodeURIComponent(model)}/verb`;
  const answer: LetibotHeadAnswer | null = await headCall(deps, target.apiKey, url, {
    method: 'POST',
    body: { line: trimmed },
  });
  if (answer === null) {
    return failure(502, 'head_unreachable', 'letibot head-api is unreachable');
  }
  if (answer.status !== 200) {
    return headFailure(answer.status, answer.data);
  }
  const run = answer.data as { verb?: unknown; ok?: unknown; text?: unknown } | null;
  return {
    ok: true,
    run: {
      verb: isPresent(run?.verb) ? (run?.verb as string).trim() : trimmed.split(/\s+/)[0].slice(1),
      ok: run?.ok !== false,
      text: isPresent(run?.text) ? (run?.text as string) : '',
    },
  };
}
