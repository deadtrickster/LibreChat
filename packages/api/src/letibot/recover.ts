/**
 * The reply a chat lost to a stream deadline. An older head-api ended a turn that outlived its
 * stream with an error ("no turn end before the stream's deadline"), and a newer one ends it on a
 * `turn_continues` notice; either way the session went on and finished the turn, and the chat kept
 * only the ending. This reads the session's own history for that turn, so the stored ending can be
 * replaced with what the session actually said. Nothing is made up: a turn the history does not
 * have is answered as missing, never guessed at.
 */
import type { LetibotHeadDeps, LetibotHeadFailure } from './head';
import type { LetibotCardsRequest } from './cards';
import { headCall, headError, present, resolveHeadTarget } from './head';
import { sessionModel } from './models';
import { normaliseLetibotMessage } from './read';
import type { TMessageContentParts } from 'librechat-data-provider';

/** One row of `GET /v1/sessions/{model}/history`. */
export type LetibotHistoryItem = {
  seq: number;
  role: string;
  text: string;
  ts: number;
  turn_id: string | null;
  /** What a `notice` row is (`monitor`, `room`, `meanwhile`), when head-api says; absent on older heads. */
  of?: string;
};

/** The rows one turn's reply is drawn from; a user row is another turn, never this one's reply. */
const REPLY_ROLES = new Set(['assistant', 'tool', 'card', 'notice']);
/** How far back the read pages before it gives up on finding the prompt. */
const HISTORY_PAGE = 200;
const HISTORY_PAGES = 5;
/** A prompt this far from when the chat sent it is another prompt with the same words. */
const PROMPT_SLACK_MS = 30 * 60_000;

export type LetibotRecovery =
  | { ok: true; state: 'found'; text: string; turnId: string }
  | { ok: true; state: 'running'; turnId: string }
  | { ok: true; state: 'missing' }
  | LetibotHeadFailure;

const squash = (value: string): string => value.replace(/\s+/g, ' ').trim();

function historyItem(value: unknown): LetibotHistoryItem | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const row = value as Record<string, unknown>;
  if (typeof row.seq !== 'number' || typeof row.role !== 'string') {
    return null;
  }
  return {
    seq: row.seq,
    role: row.role,
    text: typeof row.text === 'string' ? row.text : '',
    ts: typeof row.ts === 'number' && Number.isFinite(row.ts) ? row.ts : 0,
    turn_id: present(row.turn_id) ? row.turn_id : null,
    ...(present(row.of) ? { of: row.of } : {}),
  };
}

/** The `code` a replayed note carries: its own kind when head-api names one, else a generic note. */
export const LETIBOT_NOTE_CODE = 'transcript_note';
const NOTE_KINDS = new Set(['monitor', 'room', 'meanwhile']);

/**
 * A `notice` row as the stream draws a notice: a fence, never prose. The row is something the
 * harness put in the session (a monitor finding, a relayed room message), not the model's answer.
 */
export function noteFence(item: LetibotHistoryItem): string {
  const code = item.of != null && NOTE_KINDS.has(item.of) ? item.of : LETIBOT_NOTE_CODE;
  const contract = {
    version: 1,
    level: 'info',
    code,
    text: item.text.trim(),
    model: '',
    since_ms: 0,
  };
  return '```letibot-notice\n' + JSON.stringify(contract) + '\n```';
}

/**
 * The prompt row the chat's message became: the same words, sent closest to when the chat sent
 * them. Words alone are not enough (a person repeats "go on"), and time alone is not either.
 */
export function findPromptRow(
  items: readonly LetibotHistoryItem[],
  prompt: { text: string; createdAt?: number },
): LetibotHistoryItem | null {
  const want = squash(prompt.text);
  if (want === '') {
    return null;
  }
  let best: LetibotHistoryItem | null = null;
  let bestGap = Infinity;
  for (const item of items) {
    if (item.role !== 'user' || item.turn_id == null) {
      continue;
    }
    const said = squash(item.text);
    if (said !== want && !said.includes(want)) {
      continue;
    }
    const gap = prompt.createdAt != null && item.ts > 0 ? Math.abs(item.ts - prompt.createdAt) : 0;
    if (prompt.createdAt != null && item.ts > 0 && gap > PROMPT_SLACK_MS) {
      continue;
    }
    if (gap < bestGap) {
      best = item;
      bestGap = gap;
    }
  }
  return best;
}

/** The turn's reply as the live stream would have sent it: its rows' markdown, in order. */
export function turnReplyText(
  items: readonly LetibotHistoryItem[],
  turnId: string,
  promptSeq: number,
): string {
  return items
    .filter((item) => item.seq > promptSeq && item.turn_id === turnId && REPLY_ROLES.has(item.role))
    .sort((a, b) => a.seq - b.seq)
    .filter((item) => item.text.trim() !== '')
    .map((item) => (item.role === 'notice' ? noteFence(item) : item.text.trim()))
    .join('\n\n');
}

/**
 * Reads the session's history back from the newest page until the prompt is found, then answers
 * the turn's reply. A turn that is still the session's running one is `running`: what the history
 * has of it so far is not the reply, and replacing the error with half of it would be a guess.
 */
export async function recoverLetibotReply(
  deps: LetibotHeadDeps,
  request: LetibotCardsRequest & { prompt: { text: string; createdAt?: number } },
): Promise<LetibotRecovery> {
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
    const rows = Array.isArray(data.items) ? data.items : [];
    for (const row of rows) {
      const item = historyItem(row);
      if (item) {
        items.push(item);
      }
    }
    prompt = findPromptRow(items, request.prompt);
    if (prompt != null || typeof data.before !== 'number') {
      break;
    }
    before = data.before;
  }
  if (prompt == null || prompt.turn_id == null) {
    return { ok: true, state: 'missing' };
  }
  const turnId = prompt.turn_id;
  const newestPrompt = items
    .filter((item) => item.role === 'user' && item.turn_id != null)
    .reduce((top, item) => Math.max(top, item.seq), -1);
  if (newestPrompt === prompt.seq) {
    const status = await headCall(deps, target.apiKey, `${base}/status`, { method: 'GET' });
    const state = (status?.data as { state?: unknown } | null)?.state;
    if (status?.status === 200 && state === 'running') {
      return { ok: true, state: 'running', turnId };
    }
  }
  const text = turnReplyText(items, turnId, prompt.seq);
  return text === '' ? { ok: true, state: 'missing' } : { ok: true, state: 'found', text, turnId };
}

/**
 * The recovered reply as the chat stores and draws it: tool fences become tool_call parts with the
 * mapping a read runs, so the browser never meets a raw fence, before or after a reload.
 */
export function recoveredMessage(
  text: string,
  options: { messageId?: string; userId?: string } = {},
): { text: string; content: TMessageContentParts[] } {
  const content = [{ type: 'text', text }] as TMessageContentParts[];
  const message = normaliseLetibotMessage(
    { messageId: options.messageId, text, content },
    { backend: 'letibot', fences: 'tools', userId: options.userId },
  );
  return {
    text: message.text ?? text,
    content: (message.content ?? content) as TMessageContentParts[],
  };
}
