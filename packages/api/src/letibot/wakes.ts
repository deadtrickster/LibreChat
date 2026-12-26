/**
 * Wake turns: the session answering a delivery (a room message, a `[meanwhile]` batch, a restart)
 * with no chat prompt behind it. No completion stream was open for them, so the chat reads them
 * from the session's history and keeps each as its own reply, the way the TUI draws them.
 */
import type { LetibotHeadDeps, LetibotHeadFailure } from './head';
import type { LetibotCardsRequest } from './cards';
import type { LetibotHistoryItem } from './recover';
import { headCall, headError, resolveHeadTarget } from './head';
import { findPromptRow, historyItem, noteFence, opensTurn, turnReplyText } from './recover';
import { promptFence } from './notes';
import { sessionModel } from './models';

/** One wake turn as the chat stores it: `seq` is its opening row, `lastSeq` its newest row. */
export type LetibotWakeTurn = {
  turnId: string;
  seq: number;
  lastSeq: number;
  ts: number;
  text: string;
};

/** Where the chat's record ends: the last wake it stored, else its newest prompt. */
export type LetibotWakeAnchor = {
  /** The newest row seq the chat already holds. */
  afterSeq?: number;
  /** The chat's newest prompt, found in the history by its words and time. */
  prompt?: { text: string; createdAt?: number };
  /** The chat's newest message time: the fallback when the prompt is not in the history. */
  since?: number;
};

export type LetibotWakeTurnsResult = { ok: true; turns: LetibotWakeTurn[] } | LetibotHeadFailure;

const HISTORY_PAGE = 200;
const HISTORY_PAGES = 5;

/** The opening row's line: a delivery is a note, a peer's prompt is a prompt line. */
function openerText(item: LetibotHistoryItem): string {
  if (item.role === 'notice') {
    return noteFence(item);
  }
  return item.role === 'user' && item.text.trim() !== '' ? promptFence(item.text) : '';
}

/** Every wake turn that opens after `afterSeq` (or, with no seq, after `since`), oldest first. */
export function wakeTurns(
  items: readonly LetibotHistoryItem[],
  after: { afterSeq?: number; since?: number },
): LetibotWakeTurn[] {
  const sorted = [...items].sort((a, b) => a.seq - b.seq);
  const turns: LetibotWakeTurn[] = [];
  for (const item of sorted) {
    if (item.wake !== true || item.turn_id == null) {
      continue;
    }
    if (
      after.afterSeq != null ? item.seq <= after.afterSeq : item.ts <= (after.since ?? Infinity)
    ) {
      continue;
    }
    const turnId = item.turn_id;
    const text = [openerText(item), turnReplyText(sorted, turnId, item.seq)]
      .filter((part) => part !== '')
      .join('\n\n');
    if (text === '') {
      continue;
    }
    const lastSeq = sorted
      .filter((row) => row.turn_id === turnId && row.seq >= item.seq)
      .reduce((top, row) => Math.max(top, row.seq), item.seq);
    turns.push({ turnId, seq: item.seq, lastSeq, ts: item.ts, text });
  }
  return turns;
}

/**
 * Reads the history back from the newest page to the chat's anchor and answers the wake turns
 * after it. The session's running turn is left out: half a turn is not its reply.
 */
export async function readLetibotWakeTurns(
  deps: LetibotHeadDeps,
  request: LetibotCardsRequest & LetibotWakeAnchor,
): Promise<LetibotWakeTurnsResult> {
  const session = sessionModel(request.model);
  if (!session) {
    return { ok: false, status: 400, error: 'model is required' };
  }
  const target = await resolveHeadTarget(deps, request);
  if (!target.ok) {
    return target;
  }
  const base = `${target.baseURL}/sessions/${encodeURIComponent(session)}`;
  const items: LetibotHistoryItem[] = [];
  let before: number | null = null;
  let prompt: LetibotHistoryItem | null = null;
  for (let page = 0; page < HISTORY_PAGES; page++) {
    const query = `limit=${HISTORY_PAGE}${before != null ? `&before=${before}` : ''}`;
    const answer = await headCall(deps, target.apiKey, `${base}/history?${query}`, {
      method: 'GET',
    });
    if (answer === null) {
      return { ok: false, status: 502, error: 'letibot head-api is unreachable' };
    }
    if (answer.status !== 200) {
      return {
        ok: false,
        status: answer.status === 403 || answer.status === 404 ? answer.status : 502,
        error: headError(answer.data, 'letibot head-api could not read the history'),
      };
    }
    const data = (answer.data ?? {}) as { items?: unknown; before?: unknown };
    let oldest = Infinity;
    for (const row of Array.isArray(data.items) ? data.items : []) {
      const item = historyItem(row);
      if (item) {
        items.push(item);
        oldest = Math.min(oldest, item.seq);
      }
    }
    if (request.afterSeq != null) {
      if (oldest <= request.afterSeq) {
        break;
      }
    } else if (request.prompt != null) {
      prompt = findPromptRow(items, request.prompt);
      if (prompt != null) {
        break;
      }
    }
    if (typeof data.before !== 'number') {
      break;
    }
    before = data.before;
  }
  let after: { afterSeq?: number; since?: number };
  if (request.afterSeq != null) {
    after = { afterSeq: request.afterSeq };
  } else if (prompt != null) {
    after = { afterSeq: prompt.seq };
  } else if (request.since != null) {
    after = { since: request.since };
  } else {
    return { ok: true, turns: [] };
  }
  const turns = wakeTurns(items, after);
  const newest = items.filter(opensTurn).reduce((top, item) => Math.max(top, item.seq), -1);
  if (turns.length > 0 && turns[turns.length - 1].seq === newest) {
    const status = await headCall(deps, target.apiKey, `${base}/status`, { method: 'GET' });
    const state = (status?.data as { state?: unknown } | null)?.state;
    if (status?.status !== 200 || state === 'running') {
      turns.pop();
    }
  }
  return { ok: true, turns };
}
