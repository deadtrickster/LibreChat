/**
 * A letibot chat's selection lives with the session, beside the TUI's: head-api keeps it, and
 * this side only maps containers. head-api names a diagram by its transcript item and fence
 * index; letichat by its message, part and block. Both sides agree on the fence body's digest,
 * which is how one is turned into the other without either knowing the other's ids.
 */
import { createHash } from 'node:crypto';
import { isLetibotEndpoint } from 'librechat-data-provider';
import type { SelectionEntry, TSelection } from 'librechat-data-provider';
import type { AppConfig } from '@librechat/data-schemas';
import { getCustomEndpointConfig } from '~/app/config';
import type { LetibotHeadDeps, LetibotRefusal as LetibotHeadFailure } from './target';
import type { HeadAnswer } from './head';
import {
  isPresent,
  letibotHeadCall as headCall,
  MAX_MODEL_LENGTH,
  resolveLetibotTarget as resolveTarget,
} from './target';

export type DiagramKind = 'mermaid' | 'drawio';

export interface DiagramFence {
  /** The fence's place among the text's diagram fences: letichat's `block`. */
  block: number;
  kind: DiagramKind;
  body: string;
  sha: string;
}

const OPENING = /^\s*(`{3,}|~{3,})(.*)$/;

function diagramKind(info: string): DiagramKind | null {
  const word = info.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  if (word === 'mermaid') {
    return 'mermaid';
  }
  return word === 'drawio' || word === 'draw.io' ? 'drawio' : null;
}

/** sha256 hex of a fence body, trimmed: the one key both heads compute. */
export function fenceDigest(body: string): string {
  return createHash('sha256').update(body.trim(), 'utf8').digest('hex');
}

/**
 * The closed diagram fences of a text, in order. Every fence is tracked, so a diagram quoted
 * inside another fence is not one; an unclosed fence at the end is not counted.
 */
export function diagramFences(text: string): DiagramFence[] {
  const out: DiagramFence[] = [];
  let open: { ch: string; n: number; kind: DiagramKind | null; lines: string[] } | null = null;
  for (const line of text.split('\n')) {
    if (open) {
      const close = line.trim();
      if (close.length >= open.n && close === open.ch.repeat(close.length)) {
        if (open.kind) {
          const body = open.lines.join('\n');
          out.push({ block: out.length, kind: open.kind, body, sha: fenceDigest(body) });
        }
        open = null;
      } else {
        open.lines.push(line);
      }
      continue;
    }
    const match = OPENING.exec(line);
    if (!match) {
      continue;
    }
    const [, run, info] = match;
    /* A backtick run followed by another backtick is inline code, not a fence. */
    if (run[0] === '`' && info.includes('`')) {
      continue;
    }
    open = { ch: run[0], n: run.length, kind: diagramKind(info), lines: [] };
  }
  return out;
}

/** The fields of a stored message the mapping reads. */
export interface SelectionMessage {
  messageId: string;
  text?: string | null;
  content?: unknown;
}

/** One part's text, as the client's mermaid adapter reads it. */
export function messagePartText(message: SelectionMessage, part: number): string {
  const content = message.content as { text?: unknown }[] | undefined;
  const text = Array.isArray(content) ? content[part]?.text : undefined;
  if (typeof text === 'string') {
    return text;
  }
  if (text && typeof (text as { value?: unknown }).value === 'string') {
    return (text as { value: string }).value;
  }
  return message.text ?? '';
}

function partIndexes(message: SelectionMessage): number[] {
  const content = message.content;
  if (Array.isArray(content) && content.length > 0) {
    const parts = content.flatMap((_, i) => {
      const text = (content[i] as { text?: unknown } | null)?.text;
      return typeof text === 'string' || typeof (text as { value?: unknown })?.value === 'string'
        ? [i]
        : [];
    });
    if (parts.length > 0) {
      return parts;
    }
  }
  return [0];
}

type LcContainer = { message: string; part: number; block?: number };

/** The conversation's diagram fences both ways: digest to place (newest wins) and place to digest. */
export interface FenceIndex {
  place(sha: string): LcContainer | null;
  digest(container: LcContainer): string | null;
  hasMessage(id: string): boolean;
}

/** `messages` oldest first, as the conversation stores them. */
export function fenceIndex(messages: SelectionMessage[]): FenceIndex {
  const bySha = new Map<string, LcContainer>();
  const byPlace = new Map<string, string>();
  const ids = new Set<string>();
  for (const message of messages) {
    if (!isPresent(message?.messageId)) {
      continue;
    }
    ids.add(message.messageId);
    for (const part of partIndexes(message)) {
      for (const fence of diagramFences(messagePartText(message, part))) {
        const place = { message: message.messageId, part, block: fence.block };
        bySha.set(fence.sha, place);
        byPlace.set(`${message.messageId}\u0000${part}\u0000${fence.block}`, fence.sha);
      }
    }
  }
  return {
    place: (sha) => bySha.get(sha) ?? null,
    digest: (c) => byPlace.get(`${c.message}\u0000${c.part ?? 0}\u0000${c.block ?? 0}`) ?? null,
    hasMessage: (id) => ids.has(id),
  };
}

type HeadContainer = { message?: unknown; part?: unknown; block?: unknown; fence?: unknown };

const containerOf = (entry: SelectionEntry): HeadContainer =>
  (entry?.ref?.container ?? {}) as HeadContainer;

/**
 * One head-api entry as letichat sees it, or null when no message of this chat holds it: a
 * fence matched by digest, or a container letichat wrote itself and head-api kept as it was.
 */
export function entryToLetichat(entry: SelectionEntry, index: FenceIndex): SelectionEntry | null {
  const c = containerOf(entry);
  /* A picture or a CAD model names itself (`artifact`, `cad`), not a place in a message. */
  if (!('message' in c) && !('fence' in c)) {
    return entry;
  }
  let place: LcContainer | null = null;
  if (isPresent(c.fence)) {
    place = index.place(c.fence);
  } else if (typeof c.message === 'string' && index.hasMessage(c.message)) {
    place = {
      message: c.message,
      part: typeof c.part === 'number' ? c.part : 0,
      ...(typeof c.block === 'number' ? { block: c.block } : {}),
    };
  }
  return place ? { ...entry, ref: { ...entry.ref, container: place } } : null;
}

/** One letichat entry as head-api takes it: a diagram by its digest, anything else as it is. */
export function entryToHead(entry: SelectionEntry, index: FenceIndex): SelectionEntry {
  const c = entry.ref.container;
  if (!('message' in c)) {
    return entry;
  }
  const sha = index.digest(c);
  if (!sha) {
    return entry;
  }
  return { ...entry, ref: { ...entry.ref, container: { fence: sha } as never } };
}

/** What letichat shows of head-api's selection: the entries this chat holds, in order. */
export function selectionToLetichat(
  data: unknown,
  index: FenceIndex,
): { selection: TSelection; hidden: SelectionEntry[] } {
  const raw = (data ?? {}) as { rev?: unknown; entries?: unknown };
  const entries = Array.isArray(raw.entries) ? (raw.entries as SelectionEntry[]) : [];
  const shown: SelectionEntry[] = [];
  const hidden: SelectionEntry[] = [];
  for (const entry of entries) {
    const mapped = entryToLetichat(entry, index);
    if (mapped) {
      shown.push(mapped);
    } else {
      hidden.push(entry);
    }
  }
  const rev = typeof raw.rev === 'number' && Number.isFinite(raw.rev) ? raw.rev : 0;
  return { selection: { v: 1, rev, entries: shown }, hidden };
}

export type LetibotSelectionResult =
  | { ok: true; selection: TSelection }
  /** head-api cannot keep a selection: an old head-api, an old daemon, or none reachable. */
  | { ok: false; unsupported: true; status: number; error: string }
  | { ok: false; unsupported?: false; status: number; error: string; fence?: string };

export interface LetibotSelectionRequest {
  appConfig?: AppConfig | null;
  userId: string;
  endpoint: string;
  model: string;
  /** The conversation's messages, oldest first. */
  messages: SelectionMessage[];
}

/** Whether a conversation's endpoint is a letibot session, so its selection is the session's. */
export function isLetibotChat(appConfig: AppConfig | null | undefined, endpoint: unknown): boolean {
  if (!isPresent(endpoint)) {
    return false;
  }
  try {
    const config = getCustomEndpointConfig({ endpoint, appConfig: appConfig ?? undefined });
    return !!config && isLetibotEndpoint(config);
  } catch {
    return false;
  }
}

const unsupported = (status: number, error: string): LetibotSelectionResult => ({
  ok: false,
  unsupported: true,
  status,
  error,
});

/** How many times a write re-reads after head-api says another head moved the selection first. */
export const SELECTION_WRITE_TRIES = 3;

type Called = {
  /** Our own refusal to reach head-api; `answer` is then null. */
  refusal: LetibotHeadFailure | null;
  /** head-api's answer, or null when it could not be reached. */
  answer: HeadAnswer | null;
};

async function call(
  deps: LetibotHeadDeps,
  request: LetibotSelectionRequest,
  method: string,
  body?: unknown,
): Promise<Called> {
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return { refusal: target, answer: null };
  }
  const url = `${target.baseURL}/sessions/${encodeURIComponent(request.model)}/selection`;
  return { refusal: null, answer: await headCall(deps, target.apiKey, url, { method, body }) };
}

/** head-api's refusal as a result; 404 and 501 say it keeps no selection for this session. */
function refused(called: Called, fallback: string): LetibotSelectionResult {
  if (called.refusal) {
    return unsupported(called.refusal.status, called.refusal.error);
  }
  const answer = called.answer;
  if (answer === null) {
    return unsupported(502, 'head_unreachable');
  }
  const data = (answer.data ?? {}) as { error?: unknown; fence?: unknown };
  const error = isPresent(data.error) ? data.error.trim() : fallback;
  if (answer.status === 404 || answer.status === 501) {
    return unsupported(answer.status, error);
  }
  return {
    ok: false,
    status: answer.status,
    error,
    ...(isPresent(data.fence) ? { fence: data.fence } : {}),
  };
}

const badModel = (model: string) => !isPresent(model) || model.length > MAX_MODEL_LENGTH;

/** The session's selection, as far as this chat's messages hold it. */
export async function fetchLetibotSelection(
  deps: LetibotHeadDeps,
  request: LetibotSelectionRequest,
): Promise<LetibotSelectionResult> {
  if (badModel(request.model)) {
    return { ok: false, status: 400, error: 'model is required' };
  }
  const called = await call(deps, request, 'GET');
  if (called.answer?.status === 200) {
    return {
      ok: true,
      selection: selectionToLetichat(called.answer.data, fenceIndex(request.messages)).selection,
    };
  }
  return refused(called, 'selection read failed');
}

/**
 * Replace what this chat can see of the session's selection with `entries`. Entries another
 * head holds that no message here shows are kept: read, merge, write at the read rev, and on a
 * stale rev read again.
 */
export async function putLetibotSelection(
  deps: LetibotHeadDeps,
  request: LetibotSelectionRequest,
  entries: SelectionEntry[],
): Promise<LetibotSelectionResult> {
  if (badModel(request.model)) {
    return { ok: false, status: 400, error: 'model is required' };
  }
  const index = fenceIndex(request.messages);
  const outgoing = entries.map((entry) => entryToHead(entry, index));
  let last: LetibotSelectionResult = { ok: false, status: 409, error: 'stale_rev' };
  for (let attempt = 0; attempt < SELECTION_WRITE_TRIES; attempt++) {
    const read = await call(deps, request, 'GET');
    if (read.answer?.status !== 200) {
      return refused(read, 'selection read failed');
    }
    const { selection, hidden } = selectionToLetichat(read.answer.data, index);
    const written = await call(deps, request, 'PUT', {
      rev: selection.rev,
      entries: [...hidden, ...outgoing],
    });
    if (written.answer?.status === 200) {
      return { ok: true, selection: selectionToLetichat(written.answer.data, index).selection };
    }
    last = refused(written, 'selection write failed');
    if (last.ok || last.status !== 409) {
      return last;
    }
  }
  return last;
}

/** Clear what this chat can see; another head's entries no message here shows are kept. */
export async function clearLetibotSelection(
  deps: LetibotHeadDeps,
  request: LetibotSelectionRequest,
): Promise<LetibotSelectionResult> {
  return putLetibotSelection(deps, request, []);
}
