/**
 * What waits on the operator, from head-api's `GET /v1/attention`. A blocker in the list is
 * answered by a reply in its thread, through the rooms' own post.
 *
 * Owner-only like the rooms: a key without the owner marker meets `403 not_owner`, passed through.
 * A head that predates the list answers 404, which the client reads as "this head has no list".
 */
import type { LetibotHeadAnswer, LetibotHeadDeps } from './target';
import {
  isPresent,
  letibotHeadCall as headCall,
  resolveLetibotTarget as resolveTarget,
} from './target';
import type { LetibotRoomsFailure, LetibotRoomsRequest } from './rooms';
import { roomsHeadFailure, roomsTargetFailure } from './rooms';
import { uniqueAttention } from './signals';

/** The kinds head-api lists. A kind this build does not know is kept and drawn plainly. */
export const ATTENTION_KINDS = ['card', 'blocker', 'board', 'external', 'notice'] as const;

/** One thing waiting on the operator, as head-api lists it. `id` is stable across reads. */
export type LetibotAttentionItem = {
  kind: string;
  id: string;
  since_ms: number;
  title: string;
  body: string;
  /** The door that answers it: `card` (the cards route, in `model`), `room` (a reply in its thread), `none`. */
  answer: string;
  session?: string;
  model?: string;
  from?: string;
  seq?: number;
  room?: string;
  author?: string;
  to?: string;
  seat?: string;
  seat_id?: string;
  options?: string[];
  code?: string;
  /** For a `card`, the row `GET /v1/cards` would give for it. */
  card?: Record<string, unknown>;
};

export type LetibotAttentionError = { source: string; session?: string; why: string };

export type LetibotAttentionResult =
  | {
      ok: true;
      items: LetibotAttentionItem[];
      errors: LetibotAttentionError[];
      box: string;
      asOfMs: number;
    }
  | LetibotRoomsFailure;

function failure(status: number, code: string, message: string): LetibotRoomsFailure {
  return { ok: false, status, code, message };
}

const wholeNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;

const text = (row: Record<string, unknown>, key: string): string =>
  typeof row[key] === 'string' ? (row[key] as string) : '';

/** One item, or null for a row that is not one: no kind or no id. */
export function parseAttentionItem(value: unknown): LetibotAttentionItem | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const row = value as Record<string, unknown>;
  if (!isPresent(row.kind) || !isPresent(row.id)) {
    return null;
  }
  const item: LetibotAttentionItem = {
    kind: (row.kind as string).trim(),
    id: (row.id as string).trim(),
    since_ms: wholeNumber(row.since_ms) ?? 0,
    title: text(row, 'title'),
    body: text(row, 'body'),
    answer: isPresent(row.answer) ? (row.answer as string) : 'none',
  };
  for (const key of [
    'session',
    'model',
    'from',
    'room',
    'author',
    'to',
    'seat',
    'seat_id',
    'code',
  ] as const) {
    if (isPresent(row[key])) {
      item[key] = row[key] as string;
    }
  }
  const seq = wholeNumber(row.seq);
  if (seq !== null) {
    item.seq = seq;
  }
  if (Array.isArray(row.options)) {
    item.options = row.options.filter((o): o is string => typeof o === 'string');
  }
  if (typeof row.card === 'object' && row.card !== null && !Array.isArray(row.card)) {
    item.card = row.card as Record<string, unknown>;
  }
  return item;
}

function parseErrors(value: unknown): LetibotAttentionError[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter((e): e is Record<string, unknown> => typeof e === 'object' && e !== null)
    .map((e) => ({
      source: text(e, 'source'),
      ...(isPresent(e.session) ? { session: e.session as string } : {}),
      why: text(e, 'why'),
    }));
}

/** Everything on the head's box waiting on the operator, oldest first as head-api sends it. */
export async function fetchLetibotAttention(
  deps: LetibotHeadDeps,
  request: LetibotRoomsRequest,
): Promise<LetibotAttentionResult> {
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return roomsTargetFailure(target);
  }
  const answer: LetibotHeadAnswer | null = await headCall(
    deps,
    target.apiKey,
    `${target.baseURL}/attention`,
    { method: 'GET' },
  );
  if (answer === null) {
    return failure(502, 'head_unreachable', 'letibot head-api is unreachable');
  }
  if (answer.status === 404) {
    return failure(404, 'no_attention', 'this letibot head has no attention list');
  }
  if (answer.status !== 200) {
    return roomsHeadFailure(answer.status, answer.data);
  }
  const data = (answer.data ?? {}) as Record<string, unknown>;
  const items = uniqueAttention(
    Array.isArray(data.items)
      ? data.items
          .map(parseAttentionItem)
          .filter((item): item is LetibotAttentionItem => item !== null)
      : [],
  );
  items.sort((a, b) => a.since_ms - b.since_ms || a.id.localeCompare(b.id));
  return {
    ok: true,
    items,
    errors: parseErrors(data.errors),
    box: text(data, 'box'),
    asOfMs: wholeNumber(data.as_of_ms) ?? 0,
  };
}
