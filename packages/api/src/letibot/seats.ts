/**
 * The coordinator's seats as a chat reads them (R734): who the box knows across boxes, each seat's
 * board, and the operator's direct-message thread with it. These answer for the BOX and not for one
 * session, and they are owner-only like the rooms routes: a key without the owner marker meets
 * head-api's `403 not_owner`, which is passed through untouched so the client hides the area.
 *
 * The list and the DM thread come from the coordinator's operator seat; a board is this box's store,
 * so a seat on another box has `open_rows: null` rather than an empty board it did not read. The
 * live stream (`GET /seats/events`) carries DMs as `message` and a board that moved as `board`.
 * Reading moves no cursor; only the stream marks what the operator's seat has seen.
 */
import { logger } from '@librechat/data-schemas';
import type { AppConfig } from '@librechat/data-schemas';
import type { LetibotHeadAnswer, LetibotHeadDeps, LetibotRefusal } from './target';
import {
  isPresent,
  letibotHeadCall as headCall,
  resolveLetibotTarget as resolveTarget,
} from './target';

/** One row of a seat's board, as head-api's `todos` tool shows it. */
export type LetibotSeatTodo = {
  content: string;
  status: string;
  by: string;
  /** The condition that makes the row due, or null for an ordinary row. */
  when: unknown;
  /** What the row waits for: another row, a child, a job, a monitor, the operator, ... */
  needs: LetibotSeatNeed[];
};

/**
 * One wait in display words. An `operator` wait keeps the question's `options` and an `answered`
 * one its `reply`, so the board can answer the question by the act on that row.
 */
export type LetibotSeatNeed = {
  kind: string;
  content: string;
  options?: string[];
  reply?: string;
  /** What the wait points at, so a client can link it: a session id, a queue row, a job, a seat. */
  ref?: string;
  /** A `todo` wait's other seat; its `content` is that seat's row. */
  seat?: string;
  /** When an `external` wait began. */
  since_ms?: number;
};

/** The states the coordinator derives for a seat; a word it grows later is passed on as is. */
export const LETIBOT_SEAT_STATES = [
  'stopped',
  'unknown',
  'rate_limited',
  'provider_error',
  'waiting',
  'in_turn',
  'idle',
] as const;

/**
 * Whether a seat can act, from the coordinator's own facts: presence is not capability. Every key
 * is optional - an older head sends none, and a Claude Code seat has `state: null`.
 */
export type LetibotSeatCapability = {
  state?: string | null;
  can_act?: boolean | null;
  /** The coordinator's own sentence for the state. */
  says?: string;
  /** When a rate limit lifts. */
  until_ms?: number;
  /** The provider's words for a failed call. */
  error?: string;
  /** What a waiting seat waits on. */
  waiting_on?: string[];
  /** A local session whose context is at the wall. */
  at_wall?: boolean;
  ctx?: { resident: number; window: number };
};

/** One seat the coordinator knows, across every box: a Claude Code seat or a session. */
export type LetibotSeat = LetibotSeatCapability & {
  id: string;
  /** The printed `name@box` handle. */
  name: string;
  kind: string;
  box: string;
  live: boolean;
  who: string;
  /** The open board rows; null for a seat whose board is on another box. */
  open_rows: LetibotSeatTodo[] | null;
  last_activity_ms: number | null;
  /** True on a subagent session, which `?all=1` adds. */
  subagent?: boolean;
  /** When the board was last written; absent from an older head. */
  updated_ms?: number;
  /** The project the seat belongs to; absent from an older head. */
  project?: string;
};

/** One line of the operator's DM thread with a seat: the same seven keys a room line carries. */
export type LetibotSeatMessage = {
  seq: number;
  ts: number;
  author: string;
  kind: string;
  to: string | null;
  thread: number | null;
  text: string;
};

/** A refusal with the code the client may name and the sentence it shows. */
export type LetibotSeatsFailure = { ok: false; status: number; code: string; message: string };

export type LetibotSeatsResult = { ok: true; seats: LetibotSeat[] } | LetibotSeatsFailure;

export type LetibotSeatTodosResult =
  | { ok: true; seat: string; rows: LetibotSeatTodo[]; updatedMs: number | null }
  | LetibotSeatsFailure;

export type LetibotSeatMessagesResult =
  | { ok: true; messages: LetibotSeatMessage[]; lastSeq: number }
  | LetibotSeatsFailure;

export type LetibotSeatPostResult = { ok: true; seq: number } | LetibotSeatsFailure;

/** A row filed on a seat's board: the words as filed, and the room line that links back to it. */
export type LetibotSeatTodoFiledResult =
  | { ok: true; seat: string; content: string; lineSeq: number | null }
  | LetibotSeatsFailure;

export interface LetibotSeatTodoFileRequest extends LetibotSeatsRequest {
  seatId: string;
  content: unknown;
  /** The room line the row is filed from; both or neither. */
  room?: unknown;
  seq?: unknown;
}

/** The longest row a chat files; head-api keeps the row's words as its key. */
export const MAX_ROW_LENGTH = 1000;
/** head-api's answer to `POST …/todos/answer`: the reply that stands, and whether it already did. */
export type LetibotSeatAnswerResult =
  | {
      ok: true;
      seat: string;
      content: string;
      question: string;
      already: boolean;
      reply: string;
    }
  | LetibotSeatsFailure;

/** head-api's answer to `PATCH …/todos`: accepted, and whether the row's state changed. */
export type LetibotSeatMoveResult =
  | { ok: true; seat: string; content: string; status: string; changed: boolean }
  | LetibotSeatsFailure;

/** The opened live stream: head-api's own SSE response, still streaming. */
export type LetibotSeatStreamResult = { ok: true; response: Response } | LetibotSeatsFailure;

export interface LetibotSeatsRequest {
  appConfig?: AppConfig | null;
  userId: string;
  endpoint: string;
}

export interface LetibotSeatListRequest extends LetibotSeatsRequest {
  /** Include the local store's subagent sessions. */
  all?: boolean | string;
}

export interface LetibotSeatTodosRequest extends LetibotSeatListRequest {
  seatId: string;
}

export interface LetibotSeatMessagesRequest extends LetibotSeatsRequest {
  seatId: string;
  since?: number | string;
  last?: number | string;
}

export interface LetibotSeatPostRequest extends LetibotSeatsRequest {
  seatId: string;
  text: string;
}

/** One answer to the question a row waits on: exactly one of `choice`, `text` or `abstain`. */
export interface LetibotSeatAnswerRequest extends LetibotSeatsRequest {
  seatId: string;
  content: unknown;
  question: unknown;
  choice?: unknown;
  note?: unknown;
  text?: unknown;
  abstain?: unknown;
}

export interface LetibotSeatMoveRequest extends LetibotSeatsRequest {
  seatId: string;
  content: unknown;
  status: unknown;
}

export interface LetibotSeatEventsRequest extends LetibotSeatsRequest {
  signal?: AbortSignal;
}

/** A seat id is `box/local-id`; nothing with whitespace or a control byte is one. */
export const MAX_SEAT_ID_LENGTH = 300;
/** The most lines one read asks for, as the room read does. */
export const MAX_SEAT_PAGE = 200;

function failure(status: number, code: string, message: string): LetibotSeatsFailure {
  return { ok: false, status, code, message };
}

/** Our own refusal to reach the head: `no_user_key` is a code, anything else is a sentence. */
function targetFailure(refusal: LetibotRefusal): LetibotSeatsFailure {
  const code = /^[a-z][a-z_]*$/.test(refusal.error) ? refusal.error : 'bad_request';
  return failure(refusal.status, code, refusal.error);
}

/** The code head-api's status carries when its body spells none out. */
const CODE_BY_STATUS: Record<number, string> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'not_owner',
  404: 'no_seat',
  409: 'conflict',
  503: 'room_unreachable',
};

/** The statuses the seats routes keep: head-api's own refusals, never a generic 500. */
const PASSTHROUGH_STATUS = new Set([400, 401, 403, 404, 409, 503]);

/** The five states a board row keeps, as head-api's `PATCH …/todos` takes them. */
export const SEAT_TODO_STATUSES = [
  'pending',
  'in_progress',
  'completed',
  'postponed',
  'cancelled',
] as const;

function failureSentence(status: number, error: unknown, message: unknown): string {
  if (isPresent(message)) {
    return (message as string).trim();
  }
  if (isPresent(error)) {
    return (error as string).trim();
  }
  return `head-api answered ${status}`;
}

function headFailure(status: number, data: unknown): LetibotSeatsFailure {
  const error = (data as { error?: unknown } | null)?.error;
  const code = (error as { code?: unknown } | null)?.code;
  const message = (error as { message?: unknown } | null)?.message;
  const named = isPresent(code) ? (code as string).trim() : CODE_BY_STATUS[status];
  return failure(
    PASSTHROUGH_STATUS.has(status) ? status : 502,
    named ?? 'head_failed',
    failureSentence(status, error, message),
  );
}

const wholeNumber = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) {
    return value;
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    return Number(value.trim());
  }
  return null;
};

const count = (value: unknown): number => wholeNumber(value) ?? 0;

/** The capability keys a seat row carries, kept as head-api sent them and nothing invented. */
export function parseSeatCapability(row: Record<string, unknown>): LetibotSeatCapability {
  const out: LetibotSeatCapability = {};
  if (row.state === null) {
    out.state = null;
  } else if (isPresent(row.state)) {
    out.state = (row.state as string).trim();
  }
  if (row.can_act === null || typeof row.can_act === 'boolean') {
    out.can_act = row.can_act as boolean | null;
  }
  if (typeof row.says === 'string' && row.says.trim() !== '') {
    out.says = row.says.trim();
  }
  const until = wholeNumber(row.until_ms);
  if (until !== null) {
    out.until_ms = until;
  }
  if (typeof row.error === 'string' && row.error.trim() !== '') {
    out.error = row.error.trim();
  }
  if (Array.isArray(row.waiting_on)) {
    out.waiting_on = row.waiting_on.filter(
      (item): item is string => typeof item === 'string' && item.trim() !== '',
    );
  }
  if (typeof row.at_wall === 'boolean') {
    out.at_wall = row.at_wall;
  }
  const ctx = row.ctx as { resident?: unknown; window?: unknown } | null | undefined;
  if (typeof ctx === 'object' && ctx !== null) {
    out.ctx = { resident: count(ctx.resident), window: count(ctx.window) };
  }
  return out;
}

/** A flag a query carries: `all=1`, `all=true`, or a boolean from our own route. */
export function seatFlag(value: unknown): boolean {
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    return value === '1' || value.toLowerCase() === 'true';
  }
  return false;
}

/** A seat id the route will put in a path: present, short, and one line with no spaces. */
export function seatPathRefusal(seatId: unknown): LetibotSeatsFailure | null {
  if (!isPresent(seatId)) {
    return failure(400, 'seat_required', 'a seat id is required');
  }
  const trimmed = (seatId as string).trim();
  const dirty = Array.from(trimmed).some((char) => {
    const point = char.codePointAt(0) ?? 0;
    return char === ' ' || point <= 0x1f || point === 0x7f;
  });
  if (trimmed.length > MAX_SEAT_ID_LENGTH || dirty) {
    return failure(400, 'seat_invalid', 'a seat id is one short path, e.g. box/name');
  }
  return null;
}

/** The query's `since` and `last`, or the refusal naming the one that is not a number. */
export function seatReadQueryRefusal(query: {
  since?: unknown;
  last?: unknown;
}): LetibotSeatsFailure | null {
  for (const key of ['since', 'last'] as const) {
    const value = query[key];
    if (value === undefined || value === '') {
      continue;
    }
    if (wholeNumber(value) === null) {
      return failure(400, 'bad_request', `${key} must be a whole number`);
    }
  }
  const last = wholeNumber(query.last);
  if (last !== null && (last === 0 || last > MAX_SEAT_PAGE)) {
    return failure(400, 'bad_request', `last is between 1 and ${MAX_SEAT_PAGE}`);
  }
  return null;
}

/** The display words of one wait: the row it names, the child, the job, the question, ... */
function needText(need: Record<string, unknown>): string {
  for (const key of ['content', 'question', 'name', 'handle', 'id', 'seat', 'what']) {
    if (isPresent(need[key])) {
      return (need[key] as string).trim();
    }
  }
  return '';
}

function parseNeed(need: Record<string, unknown>): LetibotSeatNeed {
  const kind = isPresent(need.kind) ? (need.kind as string).trim() : '';
  const parsed: LetibotSeatNeed = { kind, content: needText(need) };
  if (kind === 'operator') {
    parsed.options = Array.isArray(need.options)
      ? need.options.filter((option): option is string => typeof option === 'string')
      : [];
  }
  if (kind === 'answered' && typeof need.reply === 'string') {
    parsed.reply = need.reply;
  }
  for (const key of ['id', 'handle', 'name', 'ask']) {
    const value = need[key];
    if (isPresent(value) || (typeof value === 'number' && Number.isFinite(value))) {
      parsed.ref = String(value).trim();
      break;
    }
  }
  if (kind === 'todo' && isPresent(need.seat)) {
    parsed.seat = (need.seat as string).trim();
  }
  const since = wholeNumber(need.since_ms);
  if (since !== null) {
    parsed.since_ms = since;
  }
  return parsed;
}

export function parseTodo(value: unknown): LetibotSeatTodo | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const row = value as Record<string, unknown>;
  if (!isPresent(row.content)) {
    return null;
  }
  const needs = Array.isArray(row.needs)
    ? row.needs
        .filter(
          (need): need is Record<string, unknown> => typeof need === 'object' && need !== null,
        )
        .map(parseNeed)
    : [];
  return {
    content: (row.content as string).trim(),
    status: isPresent(row.status) ? (row.status as string).trim() : '',
    by: isPresent(row.by) ? (row.by as string).trim() : '',
    when: typeof row.when === 'object' && row.when !== null ? row.when : null,
    needs,
  };
}

function parseTodos(value: unknown): LetibotSeatTodo[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map(parseTodo).filter((row): row is LetibotSeatTodo => row !== null);
}

function parseSeat(value: unknown): LetibotSeat | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const row = value as Record<string, unknown>;
  if (!isPresent(row.id)) {
    return null;
  }
  const last = wholeNumber(row.last_activity_ms);
  return {
    id: (row.id as string).trim(),
    name: isPresent(row.name) ? (row.name as string).trim() : '',
    kind: isPresent(row.kind) ? (row.kind as string).trim() : '',
    box: isPresent(row.box) ? (row.box as string).trim() : '',
    live: row.live === true,
    who: isPresent(row.who) ? (row.who as string).trim() : '',
    open_rows: Array.isArray(row.open_rows) ? parseTodos(row.open_rows) : null,
    last_activity_ms: last,
    ...(row.subagent === true ? { subagent: true } : {}),
    ...(wholeNumber(row.updated_ms) !== null
      ? { updated_ms: wholeNumber(row.updated_ms) as number }
      : {}),
    ...(isPresent(row.project) ? { project: (row.project as string).trim() } : {}),
    ...parseSeatCapability(row),
  };
}

function parseSeats(data: unknown): LetibotSeat[] {
  const list = (data as { seats?: unknown } | null)?.seats;
  if (!Array.isArray(list)) {
    return [];
  }
  return list.map(parseSeat).filter((seat): seat is LetibotSeat => seat !== null);
}

function parseMessage(value: unknown): LetibotSeatMessage | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const row = value as Record<string, unknown>;
  const seq = wholeNumber(row.seq);
  if (seq === null) {
    return null;
  }
  return {
    seq,
    ts: count(row.ts),
    author: isPresent(row.author) ? (row.author as string) : '',
    kind: isPresent(row.kind) ? (row.kind as string) : '',
    to: isPresent(row.to) ? (row.to as string) : null,
    thread: wholeNumber(row.thread),
    text: isPresent(row.text) ? (row.text as string) : '',
  };
}

function parseMessages(data: unknown): { messages: LetibotSeatMessage[]; lastSeq: number } {
  const list = (data as { messages?: unknown } | null)?.messages;
  const rows = Array.isArray(list)
    ? list.map(parseMessage).filter((row): row is LetibotSeatMessage => row !== null)
    : [];
  if (Array.isArray(list) && rows.length !== list.length) {
    logger.warn('[letibot] head-api answered a seat thread without one of its lines', {
      kept: rows.length,
      given: list.length,
    });
  }
  const lastSeq = wholeNumber((data as { last_seq?: unknown } | null)?.last_seq);
  const newest = rows.reduce((max, row) => (row.seq > max ? row.seq : max), 0);
  return { messages: rows, lastSeq: lastSeq ?? newest };
}

/** `{baseURL}/seats/{id}/...`: the seat id percent-encoded, as the rooms routes name a room. */
const seatStem = (baseURL: string, seatId: string): string =>
  `${baseURL}/seats/${encodeURIComponent(seatId.trim())}`;

/** Every seat the coordinator knows across boxes, with its open board rows and last activity. */
export async function fetchLetibotSeats(
  deps: LetibotHeadDeps,
  request: LetibotSeatListRequest,
): Promise<LetibotSeatsResult> {
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return targetFailure(target);
  }
  const query = seatFlag(request.all) ? '?all=1' : '';
  const answer: LetibotHeadAnswer | null = await headCall(
    deps,
    target.apiKey,
    `${target.baseURL}/seats${query}`,
    { method: 'GET' },
  );
  if (answer === null) {
    return failure(502, 'head_unreachable', 'letibot head-api is unreachable');
  }
  if (answer.status !== 200) {
    return headFailure(answer.status, answer.data);
  }
  return { ok: true, seats: parseSeats(answer.data) };
}

/** One seat's board as the `todos` tool shows it; finished rows only with `?all=1`. */
export async function fetchLetibotSeatTodos(
  deps: LetibotHeadDeps,
  request: LetibotSeatTodosRequest,
): Promise<LetibotSeatTodosResult> {
  const refusal = seatPathRefusal(request.seatId);
  if (refusal !== null) {
    return refusal;
  }
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return targetFailure(target);
  }
  const query = seatFlag(request.all) ? '?all=1' : '';
  const answer: LetibotHeadAnswer | null = await headCall(
    deps,
    target.apiKey,
    `${seatStem(target.baseURL, request.seatId)}/todos${query}`,
    { method: 'GET' },
  );
  if (answer === null) {
    return failure(502, 'head_unreachable', 'letibot head-api is unreachable');
  }
  if (answer.status !== 200) {
    return headFailure(answer.status, answer.data);
  }
  const data = (answer.data ?? {}) as { seat?: unknown; rows?: unknown; updated_ms?: unknown };
  return {
    ok: true,
    seat: isPresent(data.seat) ? (data.seat as string).trim() : request.seatId.trim(),
    rows: parseTodos(data.rows),
    updatedMs: wholeNumber(data.updated_ms),
  };
}

/** The operator's DM thread with one seat, oldest first. Reading moves no cursor. */
export async function readLetibotSeatMessages(
  deps: LetibotHeadDeps,
  request: LetibotSeatMessagesRequest,
): Promise<LetibotSeatMessagesResult> {
  const refusal = seatPathRefusal(request.seatId);
  if (refusal !== null) {
    return refusal;
  }
  const query = seatReadQueryRefusal({ since: request.since, last: request.last });
  if (query !== null) {
    return query;
  }
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return targetFailure(target);
  }
  const params = new URLSearchParams();
  if (wholeNumber(request.since) !== null) {
    params.set('since', String(wholeNumber(request.since)));
  }
  if (wholeNumber(request.last) !== null) {
    params.set('last', String(wholeNumber(request.last)));
  }
  const tail = params.toString();
  const answer: LetibotHeadAnswer | null = await headCall(
    deps,
    target.apiKey,
    `${seatStem(target.baseURL, request.seatId)}/messages${tail === '' ? '' : `?${tail}`}`,
    { method: 'GET' },
  );
  if (answer === null) {
    return failure(502, 'head_unreachable', 'letibot head-api is unreachable');
  }
  if (answer.status !== 200) {
    return headFailure(answer.status, answer.data);
  }
  const { messages, lastSeq } = parseMessages(answer.data);
  return { ok: true, messages, lastSeq };
}

/** Say one DM to a seat as the operator; head-api answers the `seq` the room gave it. */
export async function postLetibotSeatMessage(
  deps: LetibotHeadDeps,
  request: LetibotSeatPostRequest,
): Promise<LetibotSeatPostResult> {
  const refusal = seatPathRefusal(request.seatId);
  if (refusal !== null) {
    return refusal;
  }
  const text = typeof request.text === 'string' ? request.text : '';
  if (text.trim() === '') {
    return failure(400, 'text_required', 'text is required');
  }
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return targetFailure(target);
  }
  const answer: LetibotHeadAnswer | null = await headCall(
    deps,
    target.apiKey,
    `${seatStem(target.baseURL, request.seatId)}/messages`,
    { method: 'POST', body: { text } },
  );
  if (answer === null) {
    return failure(502, 'head_unreachable', 'letibot head-api is unreachable');
  }
  if (answer.status !== 201 && answer.status !== 200) {
    return headFailure(answer.status, answer.data);
  }
  const seq = wholeNumber((answer.data as { seq?: unknown } | null)?.seq);
  if (seq === null) {
    logger.warn('[letibot] head-api accepted a seat DM without a seq');
    return failure(502, 'head_error', 'letibot head-api accepted the line without a seq');
  }
  // A seq is success only once the thread holds it as the operator's line with these words: a
  // replayed request id answers an older seq for a line never written.
  const back: LetibotHeadAnswer | null = await headCall(
    deps,
    target.apiKey,
    `${seatStem(target.baseURL, request.seatId)}/messages?since=${Math.max(0, seq - 1)}`,
    { method: 'GET' },
  );
  const line =
    back !== null && back.status === 200
      ? parseMessages(back.data).messages.find((m) => m.seq === seq)
      : undefined;
  if (line == null || line.author !== 'operator' || !line.text.trim().startsWith(text.trim())) {
    logger.warn(`[letibot] seat DM answered #${seq} for a line the thread does not hold`);
    return failure(
      502,
      'room_unconfirmed',
      `the room answered #${seq}, which is not this line: it was not said`,
    );
  }
  return { ok: true, seq };
}

/**
 * The body `POST …/todos/answer` carries, or the refusal naming what is wrong with it. One of
 * `choice` (1-based, with an optional `note`), `text` or `abstain`: which half a person meant is
 * not ours to guess, so two together are refused here as head-api refuses them.
 */
export function seatAnswerBody(
  request: Pick<
    LetibotSeatAnswerRequest,
    'content' | 'question' | 'choice' | 'note' | 'text' | 'abstain'
  >,
): { ok: true; body: Record<string, unknown> } | LetibotSeatsFailure {
  if (!isPresent(request.content)) {
    return failure(400, 'invalid_request', "`content` is required: the row's exact words");
  }
  if (!isPresent(request.question)) {
    return failure(400, 'invalid_request', '`question` is required: the question the row waits on');
  }
  const body: Record<string, unknown> = {
    content: (request.content as string).trim(),
    question: (request.question as string).trim(),
  };
  const text = isPresent(request.text) ? (request.text as string).trim() : '';
  const note = isPresent(request.note) ? (request.note as string).trim() : '';
  const hasChoice = request.choice !== undefined && request.choice !== null;
  const abstain = request.abstain === true;
  if ([hasChoice, text !== '', abstain].filter(Boolean).length !== 1) {
    return failure(
      400,
      'invalid_request',
      '`choice`, `text` or `abstain` is required, exactly one of them',
    );
  }
  if (hasChoice) {
    const choice = wholeNumber(request.choice);
    if (choice === null || choice < 1) {
      return failure(
        400,
        'invalid_request',
        "`choice` is a number from 1: the option's place in the question's list",
      );
    }
    body.choice = choice;
    if (note !== '') {
      body.note = note;
    }
  } else if (note !== '') {
    return failure(400, 'invalid_request', '`note` qualifies a `choice`');
  } else if (text !== '') {
    body.text = text;
  } else {
    body.abstain = true;
  }
  return { ok: true, body };
}

/**
 * The operator's answer to the question a row on the seat's board waits on: the explicit act on
 * that row, never a chat line. head-api answers `already: true` with the reply that stands when the
 * question was answered before, and its `no_row`, `no_question`, `invalid_answer` and
 * `held_elsewhere` refusals pass through with their sentences.
 */
export async function answerLetibotSeatTodo(
  deps: LetibotHeadDeps,
  request: LetibotSeatAnswerRequest,
): Promise<LetibotSeatAnswerResult> {
  const refusal = seatPathRefusal(request.seatId);
  if (refusal !== null) {
    return refusal;
  }
  const shaped = seatAnswerBody(request);
  if (!shaped.ok) {
    return shaped;
  }
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return targetFailure(target);
  }
  const answer: LetibotHeadAnswer | null = await headCall(
    deps,
    target.apiKey,
    `${seatStem(target.baseURL, request.seatId)}/todos/answer`,
    { method: 'POST', body: shaped.body },
  );
  if (answer === null) {
    return failure(502, 'head_unreachable', 'letibot head-api is unreachable');
  }
  if (answer.status !== 200) {
    return headFailure(answer.status, answer.data);
  }
  const data = (answer.data ?? {}) as Record<string, unknown>;
  return {
    ok: true,
    seat: isPresent(data.seat) ? (data.seat as string).trim() : request.seatId.trim(),
    content: isPresent(data.content) ? (data.content as string) : (shaped.body.content as string),
    question: isPresent(data.question)
      ? (data.question as string)
      : (shaped.body.question as string),
    already: data.already === true,
    reply: typeof data.reply === 'string' ? data.reply : '',
  };
}

/**
 * Move one of the operator's own rows: `completed` marks it done, `pending` opens it again. A row
 * the model wrote is head-api's `403 not_yours`; the write is queued, so `202` is success.
 */
export async function moveLetibotSeatTodo(
  deps: LetibotHeadDeps,
  request: LetibotSeatMoveRequest,
): Promise<LetibotSeatMoveResult> {
  const refusal = seatPathRefusal(request.seatId);
  if (refusal !== null) {
    return refusal;
  }
  if (!isPresent(request.content)) {
    return failure(400, 'no_content', 'the body names no `content`: a row is its words');
  }
  const status = isPresent(request.status) ? (request.status as string).trim() : '';
  if (!(SEAT_TODO_STATUSES as readonly string[]).includes(status)) {
    return failure(
      400,
      'bad_status',
      `\`${status}\` is not a state the board keeps: ${SEAT_TODO_STATUSES.join(', ')}`,
    );
  }
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return targetFailure(target);
  }
  const content = (request.content as string).trim();
  const answer: LetibotHeadAnswer | null = await headCall(
    deps,
    target.apiKey,
    `${seatStem(target.baseURL, request.seatId)}/todos`,
    { method: 'PATCH', body: { content, status } },
  );
  if (answer === null) {
    return failure(502, 'head_unreachable', 'letibot head-api is unreachable');
  }
  if (answer.status !== 202 && answer.status !== 200) {
    return headFailure(answer.status, answer.data);
  }
  const data = (answer.data ?? {}) as Record<string, unknown>;
  return {
    ok: true,
    seat: isPresent(data.seat) ? (data.seat as string).trim() : request.seatId.trim(),
    content: isPresent(data.content) ? (data.content as string) : content,
    status: isPresent(data.status) ? (data.status as string) : status,
    changed: data.changed !== false,
  };
}

/**
 * Open the seats stream: `message` events for the operator's DMs and `board` events for a board
 * that moved. The key goes out in the header and never comes back: the caller gets the upstream
 * response to read from, and the refusal is head-api's own, before any frame is sent.
 */
export async function openLetibotSeatEvents(
  deps: LetibotHeadDeps,
  request: LetibotSeatEventsRequest,
): Promise<LetibotSeatStreamResult> {
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return targetFailure(target);
  }
  const fetchImpl = deps.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(`${target.baseURL}/seats/events`, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${target.apiKey}`,
        accept: 'text/event-stream',
      },
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    });
  } catch (error) {
    if (request.signal?.aborted === true) {
      return failure(499, 'aborted', 'the browser left before the stream opened');
    }
    const message = error instanceof Error ? error.message : String(error);
    logger.warn('[letibot] seats stream request failed', message);
    return failure(502, 'head_unreachable', 'letibot head-api is unreachable');
  }
  if (response.status !== 200) {
    const data = await response.json().catch(() => null);
    return headFailure(response.status, data);
  }
  return { ok: true, response };
}

/**
 * File one row on a seat's board as the operator. With `room` and `seq` the row names the line it
 * came from and head-api answers in that line's thread with a ref to the row, so each links to the
 * other. head-api's refusals keep their code: `no_board`, `already_there`, `no_daemon`.
 */
export async function fileLetibotSeatTodo(
  deps: LetibotHeadDeps,
  request: LetibotSeatTodoFileRequest,
): Promise<LetibotSeatTodoFiledResult> {
  const refusal = seatPathRefusal(request.seatId);
  if (refusal !== null) {
    return refusal;
  }
  const content = typeof request.content === 'string' ? request.content.trim() : '';
  if (content === '' || content.length > MAX_ROW_LENGTH) {
    return failure(400, 'no_content', `a row is 1 to ${MAX_ROW_LENGTH} characters`);
  }
  const body: Record<string, unknown> = { content };
  const hasRoom = isPresent(request.room);
  const seq = wholeNumber(request.seq);
  if (hasRoom !== (seq !== null)) {
    return failure(400, 'bad_request', 'room and seq go together');
  }
  if (hasRoom && seq !== null) {
    body.room = (request.room as string).trim();
    body.seq = seq;
  }
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return targetFailure(target);
  }
  const answer: LetibotHeadAnswer | null = await headCall(
    deps,
    target.apiKey,
    `${seatStem(target.baseURL, request.seatId)}/todos`,
    { method: 'POST', body },
  );
  if (answer === null) {
    return failure(502, 'head_unreachable', 'letibot head-api is unreachable');
  }
  if (answer.status !== 201 && answer.status !== 200) {
    return headFailure(answer.status, answer.data);
  }
  const data = (answer.data ?? {}) as { seat?: unknown; content?: unknown; line_seq?: unknown };
  return {
    ok: true,
    seat: isPresent(data.seat) ? (data.seat as string).trim() : request.seatId.trim(),
    content: isPresent(data.content) ? (data.content as string) : content,
    lineSeq: wholeNumber(data.line_seq),
  };
}
