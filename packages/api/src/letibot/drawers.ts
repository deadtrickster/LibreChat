/**
 * A letibot session's subagents and its board, as head-api serves them: the children list, one
 * child's transcript page, and the board rows read and written. Owner-only routes under
 * `/sessions/{model}/`, all called with the requesting user's own stored key. The transcript is
 * read-only (a chat never prompts a subagent), and only an operator's own board row is moved from
 * here — head-api refuses a model's row with `not_yours`, and that code is passed through.
 */
import type {
  LetibotChild,
  LetibotChildTranscriptResponse,
  LetibotTodo,
  LetibotTodoWriteResponse,
} from 'librechat-data-provider';
import {
  LETIBOT_TODO_STATUSES,
  parseLetibotChildTranscript,
  parseLetibotChildren,
  parseLetibotTodoWrite,
  parseLetibotTodos,
} from 'librechat-data-provider';
import type { AppConfig } from '@librechat/data-schemas';
import type { LetibotHeadAnswer, LetibotHeadDeps, LetibotRefusal } from './target';
import {
  isPresent,
  letibotHeadCall as headCall,
  MAX_MODEL_LENGTH,
  resolveLetibotTarget as resolveTarget,
} from './target';

/** A refusal with a code the client can name and a sentence it can show. */
export type LetibotDrawerFailure = { ok: false; status: number; code: string; message: string };

export interface LetibotChildRequest {
  appConfig?: AppConfig | null;
  userId: string;
  endpoint: string;
  model: string;
}

export interface LetibotTranscriptRequest extends LetibotChildRequest {
  child: string;
  /** How many rows a page holds; head-api clamps to 200. */
  limit?: number;
  /** The ordinal to stop at: the page is the newest rows below it. */
  before?: number | null;
}

export interface LetibotTodoWriteRequest extends LetibotChildRequest {
  content: string;
  status?: string;
}

export type LetibotChildrenResult = { ok: true; children: LetibotChild[] } | LetibotDrawerFailure;

export type LetibotTranscriptResult =
  | { ok: true; page: LetibotChildTranscriptResponse }
  | LetibotDrawerFailure;

export type LetibotTodosResult = { ok: true; todos: LetibotTodo[] } | LetibotDrawerFailure;

export type LetibotTodoWriteResult =
  | { ok: true; status: number; written: LetibotTodoWriteResponse }
  | LetibotDrawerFailure;

/** A board row's words are its key: the board's own cap on them, which head-api answers 400 over. */
export const MAX_TODO_CONTENT_LENGTH = 4096;

function failure(status: number, code: string, message: string): LetibotDrawerFailure {
  return { ok: false, status, code, message };
}

/** Our own refusal to reach the head: `no_user_key` is a code, anything else is a sentence. */
function targetFailure(refusal: LetibotRefusal): LetibotDrawerFailure {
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

/** head-api's `{ error: { code, message } }` as a sentence: its message, else its error word, else the status. */
function failureSentence(error: unknown, message: unknown, status: number): string {
  if (isPresent(message)) {
    return message.trim();
  }
  if (isPresent(error)) {
    return error.trim();
  }
  return `head-api answered ${status}`;
}

function headFailure(status: number, data: unknown): LetibotDrawerFailure {
  const error = (data as { error?: unknown } | null)?.error;
  const code = (error as { code?: unknown } | null)?.code;
  const message = (error as { message?: unknown } | null)?.message;
  return failure(
    status,
    typeof code === 'string' && code.trim()
      ? code.trim()
      : (CODE_BY_STATUS[status] ?? 'head_failed'),
    failureSentence(error, message, status),
  );
}

const modelFailure = (): LetibotDrawerFailure =>
  failure(400, 'model_required', 'model is required');

/** `{baseURL}/sessions/{model}`: the session's own route stem, the model percent-encoded. */
const sessionStem = (baseURL: string, model: string): string =>
  `${baseURL}/sessions/${encodeURIComponent(model)}`;

/** The child ids a path may carry: head-api's are `s-…` and a slash would name another route. */
const CHILD_ID = /^[^\s/]{1,256}$/;

/** The subagents a session is running or has run, in the daemon's own order. */
export async function fetchLetibotChildren(
  deps: LetibotHeadDeps,
  request: LetibotChildRequest,
): Promise<LetibotChildrenResult> {
  const { model } = request;
  if (!isPresent(model) || model.length > MAX_MODEL_LENGTH) {
    return modelFailure();
  }
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return targetFailure(target);
  }
  const answer = await headCall(
    deps,
    target.apiKey,
    `${sessionStem(target.baseURL, model)}/children`,
    {
      method: 'GET',
    },
  );
  if (answer === null) {
    return failure(502, 'head_unreachable', 'letibot head-api is unreachable');
  }
  if (answer.status !== 200) {
    return headFailure(answer.status, answer.data);
  }
  return { ok: true, children: parseLetibotChildren(answer.data).children };
}

/** A transcript page is the newest rows below `before`, at most 200; a word or 0 is head-api's 400. */
function pageQuery(limit: number | undefined, before: number | null | undefined): string {
  const params = new URLSearchParams();
  if (Number.isFinite(limit) && (limit as number) > 0) {
    params.set('limit', String(Math.min(200, Math.floor(limit as number))));
  }
  if (typeof before === 'number' && Number.isFinite(before) && before > 0) {
    params.set('before', String(Math.floor(before)));
  }
  const query = params.toString();
  return query === '' ? '' : `?${query}`;
}

/**
 * One page of a child's transcript. Read-only: a chat never prompts a subagent, and the rows are
 * the daemon's own, with the tool fence the completion stream sends for the same call.
 */
export async function fetchLetibotChildTranscript(
  deps: LetibotHeadDeps,
  request: LetibotTranscriptRequest,
): Promise<LetibotTranscriptResult> {
  const { model, child } = request;
  if (!isPresent(model) || model.length > MAX_MODEL_LENGTH) {
    return modelFailure();
  }
  if (!isPresent(child) || !CHILD_ID.test(child.trim())) {
    return failure(400, 'child_required', 'child is required');
  }
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return targetFailure(target);
  }
  const url = `${sessionStem(target.baseURL, model)}/children/${encodeURIComponent(
    child.trim(),
  )}/transcript${pageQuery(request.limit, request.before)}`;
  const answer = await headCall(deps, target.apiKey, url, { method: 'GET' });
  if (answer === null) {
    return failure(502, 'head_unreachable', 'letibot head-api is unreachable');
  }
  if (answer.status !== 200) {
    return headFailure(answer.status, answer.data);
  }
  return { ok: true, page: parseLetibotChildTranscript(answer.data) };
}

/** The session's board, every row with its status, its author and the edges it waits on. */
export async function fetchLetibotTodos(
  deps: LetibotHeadDeps,
  request: LetibotChildRequest,
): Promise<LetibotTodosResult> {
  const { model } = request;
  if (!isPresent(model) || model.length > MAX_MODEL_LENGTH) {
    return modelFailure();
  }
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return targetFailure(target);
  }
  const answer = await headCall(
    deps,
    target.apiKey,
    `${sessionStem(target.baseURL, model)}/todos`,
    {
      method: 'GET',
    },
  );
  if (answer === null) {
    return failure(502, 'head_unreachable', 'letibot head-api is unreachable');
  }
  if (answer.status !== 200) {
    return headFailure(answer.status, answer.data);
  }
  return { ok: true, todos: parseLetibotTodos(answer.data).todos };
}

/** The body of a board write: the words, and the status when the client sent one of the five. */
function writeBody(content: string, status: string | undefined): Record<string, string> {
  const body: Record<string, string> = { content };
  if (isPresent(status)) {
    body.status = status.trim();
  }
  return body;
}

/** What a write is refused with before head-api is asked: its code and sentence, or null. */
function writeFailure(content: string, status: string | undefined): LetibotDrawerFailure | null {
  const trimmed = content.trim();
  if (!isPresent(trimmed)) {
    return failure(400, 'no_content', 'a row needs words');
  }
  if (Buffer.byteLength(trimmed, 'utf8') > MAX_TODO_CONTENT_LENGTH) {
    return failure(400, 'no_content', `a row's words are at most ${MAX_TODO_CONTENT_LENGTH} bytes`);
  }
  if (isPresent(status) && !(LETIBOT_TODO_STATUSES as readonly string[]).includes(status.trim())) {
    return failure(400, 'bad_status', 'a status is one of the five words the board knows');
  }
  return null;
}

/**
 * Add a row to the operator's half of the board. head-api queues the frame and answers 202 with the
 * row as it took it; the read-back is `GET …/todos`.
 */
export async function addLetibotTodo(
  deps: LetibotHeadDeps,
  request: LetibotTodoWriteRequest,
): Promise<LetibotTodoWriteResult> {
  const { model, content } = request;
  if (!isPresent(model) || model.length > MAX_MODEL_LENGTH) {
    return modelFailure();
  }
  const refused = writeFailure(content, request.status);
  if (refused) {
    return refused;
  }
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return targetFailure(target);
  }
  const answer: LetibotHeadAnswer | null = await headCall(
    deps,
    target.apiKey,
    `${sessionStem(target.baseURL, model)}/todos`,
    { method: 'POST', body: writeBody(content.trim(), request.status) },
  );
  return writeAnswer(answer);
}

/**
 * Move the state of the one operator row with exactly these words. A row the model wrote is
 * head-api's 403 `not_yours`, passed through by its code so the board can say so.
 */
export async function moveLetibotTodo(
  deps: LetibotHeadDeps,
  request: LetibotTodoWriteRequest,
): Promise<LetibotTodoWriteResult> {
  const { model, content } = request;
  if (!isPresent(model) || model.length > MAX_MODEL_LENGTH) {
    return modelFailure();
  }
  const refused = writeFailure(content, request.status);
  if (refused) {
    return refused;
  }
  /* A move names the state it moves to: head-api would read a body without one as the same
   * words with no move, so it is refused here in the board's own vocabulary. */
  if (!isPresent(request.status)) {
    return failure(400, 'bad_status', 'a status is one of the five words the board knows');
  }
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return targetFailure(target);
  }
  const answer: LetibotHeadAnswer | null = await headCall(
    deps,
    target.apiKey,
    `${sessionStem(target.baseURL, model)}/todos`,
    { method: 'PATCH', body: writeBody(content.trim(), request.status) },
  );
  return writeAnswer(answer);
}

function writeAnswer(answer: LetibotHeadAnswer | null): LetibotTodoWriteResult {
  if (answer === null) {
    return failure(502, 'head_unreachable', 'letibot head-api is unreachable');
  }
  if (answer.status !== 202) {
    return headFailure(answer.status, answer.data);
  }
  return { ok: true, status: 202, written: parseLetibotTodoWrite(answer.data) };
}
