/**
 * The box's rooms: the room list of the operator's seat, one room's lines, one line said as the
 * operator, and the live stream of every line said in those rooms.
 *
 * These routes answer for the BOX and not for one session, and they are owner-only like the
 * session lists: head-api opens the same operator seat on the room coordinator that the TUI's room
 * pane speaks through, so a chat that writes one says the line **as the operator** and no body
 * field can name another author. A key without the owner marker meets head-api's `403 not_owner`,
 * which is passed through untouched so the client can hide the area for that account.
 *
 * The room's own rules are the route's rules. A line over the room's cap, a room no derivation
 * would have written, a word `kind` does not name and a coordinator nobody can reach all come back
 * as head-api's own answer — its status, its code and its sentence — because that sentence is what
 * the operator reads in the TUI and nothing here may rewrite it. Only the wire-shape refusals
 * (no text, a room id that is not one, a query value that is not a number) are ours.
 *
 * Reading moves nothing: `GET …/messages` is the room's own read and the operator's inbox cursor
 * stands where the TUI left it. The live stream is the one thing that does move it, which is why
 * the client attaches it only while the panel is open.
 */
import { logger } from '@librechat/data-schemas';
import type { AppConfig } from '@librechat/data-schemas';
import type { LetibotHeadAnswer, LetibotHeadDeps, LetibotRefusal } from './target';
import type { LetibotSeatCapability } from './seats';
import type { LetibotMediaResult } from './media';
import {
  isPresent,
  letibotHeadCall as headCall,
  resolveLetibotTarget as resolveTarget,
} from './target';
import { parseSeatCapability, seatFlag } from './seats';
import { openLetibotBytes } from './media';

/** A room as `GET {baseURL}/rooms` lists it: who is in it and where its seat stands. */
export type LetibotRoom = {
  room: string;
  members: number;
  last_seq: number;
  unread: number;
  /** Added by newer heads; an older head leaves them out and the client falls back to the id. */
  kind?: string;
  project?: string;
  /** What a person calls the room: the project's folder name, empty for the host room. */
  label?: string;
  /** The newest line's `ts`, 0 for an empty room. */
  last_ts?: number;
  archived_ms?: number;
  /** Lines from others after the reader's mark (sent in `read` or kept by the head), capped at 100. */
  unread_since_read?: number;
  /** The mark that count started from. */
  read_seq?: number;
};

/** A live seat as `GET {baseURL}/rooms/who` lists it: the handle a dm is addressed to and what it is doing. */
export type LetibotRoomSeat = LetibotSeatCapability & {
  name: string;
  id: string;
  seat_id: string;
  kind: string;
  connected: boolean;
  project: string;
  label: string;
  doing: string;
  box: string;
  /** The project's name (registry or folder label); `project` is the room key. Newer heads only. */
  project_name?: string;
  /**
   * The coordinator's verdicts a listing folds by, derived once for every reader: the room's own
   * machinery, a seat nobody has heard from for a day, and a session a seat started as a package.
   * Absent from an older head, which folded nothing and offered every one of them.
   */
  infra?: boolean;
  gone?: boolean;
  package?: boolean;
  /** The starter's seat id, spelled exactly like `id`; only where this box's tree names one. */
  parent?: string;
  /** How many sessions this one started — the badge a parent carries with its packages folded in. */
  children_count?: number;
};

/**
 * One line of a room, exactly the seven keys a chat draws a row from. `kind` is the AUTHOR's seat
 * (`operator`, `session`, `external`, `harness`), not the `kind` a post may name: a `fyi` line a
 * session said reads back with `kind: "session"`.
 */
export type LetibotRoomMessage = {
  seq: number;
  ts: number;
  author: string;
  kind: string;
  to: string | null;
  thread: number | null;
  text: string;
  /** The pictures the line carries, from the coordinator's blob store. Absent on a line with none. */
  attachments?: LetibotRoomAttachment[];
  /** The rows, asks and evidence the line is about; head-api leaves out the room's own kinds. */
  refs?: LetibotRoomRef[];
  reactions?: LetibotRoomReaction[];
  /** Present when the line is pinned. */
  pinned?: LetibotRoomPinMark;
  /** The line's own kind as it was said (`post`, `fyi`, `blocker`, `decision`…); a newer head only. */
  say?: string;
};

export type LetibotRoomRef = { kind: string; id: string };
export type LetibotRoomReaction = { emoji: string; count: number; by: string[]; mine: boolean };
export type LetibotRoomPinMark = { by: string; ms: number };

/** One pinned line, as `GET {baseURL}/rooms/{room}/pins` lists it, newest pin first. */
export type LetibotRoomPin = {
  seq: number;
  by: string;
  ms: number;
  author: string;
  ts: number;
  text: string;
};

/** One picture a room line carries: its sha256 id and what the store knows of it. */
export type LetibotRoomAttachment = {
  id: string;
  mime: string;
  name: string;
  bytes: number;
  w?: number;
  h?: number;
};

export type LetibotRoomBlobResult =
  | { ok: true; attachment: LetibotRoomAttachment }
  | LetibotRoomsFailure;

/** A refusal with the code the client may name and the sentence it shows. */
export type LetibotRoomsFailure = { ok: false; status: number; code: string; message: string };

export type LetibotRoomsResult = { ok: true; rooms: LetibotRoom[] } | LetibotRoomsFailure;

export type LetibotRoomWhoResult =
  | { ok: true; you: string; seats: LetibotRoomSeat[] }
  | LetibotRoomsFailure;

export type LetibotRoomReadResult =
  | { ok: true; messages: LetibotRoomMessage[]; lastSeq: number }
  | LetibotRoomsFailure;

export type LetibotRoomPostResult = { ok: true; seq: number } | LetibotRoomsFailure;

export type LetibotRoomPinsResult = { ok: true; pins: LetibotRoomPin[] } | LetibotRoomsFailure;

export type LetibotRoomPinResult =
  | { ok: true; room: string; seq: number; pinned: boolean }
  | LetibotRoomsFailure;

export type LetibotRoomReactResult =
  | { ok: true; room: string; seq: number; reactions: LetibotRoomReaction[] }
  | LetibotRoomsFailure;

export interface LetibotRoomMarkRequest extends LetibotRoomsRequest {
  room: string;
  seq: unknown;
  /** Absent is on: a pin or a reaction is added unless the body says false. */
  on?: unknown;
}

export interface LetibotRoomReactRequest extends LetibotRoomMarkRequest {
  emoji: unknown;
}

export interface LetibotRoomSearchRequest extends LetibotRoomsRequest {
  room: string;
  q: unknown;
  last?: number | string;
}

/** The opened live stream: head-api's own SSE response, still streaming. */
export type LetibotRoomStreamResult = { ok: true; response: Response } | LetibotRoomsFailure;

export interface LetibotRoomsRequest {
  appConfig?: AppConfig | null;
  userId: string;
  endpoint: string;
}

export interface LetibotRoomListRequest extends LetibotRoomsRequest {
  /** The chat's read marks, `<room>:<seq>` pairs joined by commas, passed to head-api as is. */
  read?: unknown;
}

export interface LetibotRoomWhoRequest extends LetibotRoomsRequest {
  /** Ask for the seats the default list folds out: the room's own machinery and a day-silent one. */
  all?: unknown;
}

export interface LetibotRoomReadRequest extends LetibotRoomsRequest {
  room: string;
  /** Read the lines said after this `seq` (head-api's default is 0). A query value arrives as text. */
  since?: number | string;
  /** The newest N lines of what `since` leaves. */
  last?: number | string;
  /** One thread, by its root `seq`. */
  thread?: number | string;
  /** Only lines older than this `seq`: one page back. */
  before?: number | string;
}

export interface LetibotRoomPostRequest extends LetibotRoomReadRequest {
  text: string;
  /** Blob ids from an upload, each a string or `{ id, name }`; checked before head-api is asked. */
  attachments?: unknown;
  /** The seat the line is addressed to, as the room prints it (`name@box`). */
  to?: string;
  kind?: string;
}

export interface LetibotRoomBlobUploadRequest extends LetibotRoomsRequest {
  bytes: Buffer;
  /** What the file was called on the device; head-api reads the type from the bytes. */
  filename?: string;
}

export interface LetibotRoomBlobRequest extends LetibotRoomsRequest {
  id: string;
  signal?: AbortSignal;
}

export interface LetibotRoomEventsRequest extends LetibotRoomsRequest {
  /** Abandoned when the browser leaves: it is the only thing that ends the upstream read. */
  signal?: AbortSignal;
}

/** A room id is `host`, `dm` or `project/<key>`; nothing with whitespace or a control byte is one. */
export const MAX_ROOM_LENGTH = 200;
/** A blob id is the sha256 hex of its bytes: nothing else goes in a path. */
const ROOM_BLOB_ID = /^[0-9a-f]{64}$/;
/** The room's own caps: four pictures a line, 8 MiB each. */
export const MAX_ROOM_ATTACHMENTS: number = 4;
export const MAX_ROOM_BLOB_BYTES: number = 8 * 1024 * 1024;
export const LETIBOT_ROOM_UPLOAD_TIMEOUT_MS: number = 60_000;

export function isRoomBlobId(value: unknown): value is string {
  return typeof value === 'string' && ROOM_BLOB_ID.test(value);
}

/** A page of a room's lines, and the most head-api is ever asked for at once. */
export const MAX_ROOM_PAGE = 200;
/** The room's own cap on one line, as the refusal counts it. Kept here so client and server agree. */
export const ROOM_TEXT_CAP = 4000;
/** The `kind` words a post may name. head-api is the authority; this is what the client offers. */
export const ROOM_POST_KINDS = ['post', 'fyi', 'ask', 'blocker', 'decision', 'announce'] as const;

function failure(status: number, code: string, message: string): LetibotRoomsFailure {
  return { ok: false, status, code, message };
}

/** Our own refusal to reach the head: `no_user_key` is a code, anything else is a sentence. */
export function roomsTargetFailure(refusal: LetibotRefusal): LetibotRoomsFailure {
  const code = /^[a-z][a-z_]*$/.test(refusal.error) ? refusal.error : 'bad_request';
  return failure(refusal.status, code, refusal.error);
}

/** The code head-api's status carries when its body spells none out. */
const CODE_BY_STATUS: Record<number, string> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'not_owner',
  404: 'unknown_chat_room',
  409: 'conflict',
  503: 'room_unreachable',
};

/**
 * The statuses the room's own answer keeps: its cap and its `kind` word (400), a key that is not
 * the owner's (401, 403), a room that is not there or not yours (404), a room that will not take
 * the line (409), and no coordinator at the socket (503) — that one naming the socket, never an
 * empty list a chat could mistake for a quiet box.
 */
/** 413 and 415 are the blob store's own: a file over its cap, a file that is not a picture. */
const PASSTHROUGH_STATUS = new Set([400, 401, 403, 404, 409, 413, 415, 503]);

/**
 * head-api's refusal, its own words: `{"error":{"code","message"}}`, or its `{"error":"…"}`, or
 * its status alone. Anything the room did not refuse itself is the head failing, which is a 502.
 */
/** The room's sentence, falling back through the shapes head-api answers in. */
function failureSentence(status: number, error: unknown, message: unknown): string {
  if (isPresent(message)) {
    return (message as string).trim();
  }
  if (isPresent(error)) {
    return (error as string).trim();
  }
  return `head-api answered ${status}`;
}

export function roomsHeadFailure(status: number, data: unknown): LetibotRoomsFailure {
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

const count = (value: unknown): number => {
  const parsed = wholeNumber(value);
  return parsed ?? 0;
};

export function parseRoom(value: unknown): LetibotRoom | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const row = value as Record<string, unknown>;
  if (!isPresent(row.room)) {
    return null;
  }
  const room: LetibotRoom = {
    room: (row.room as string).trim(),
    members: count(row.members),
    last_seq: count(row.last_seq),
    unread: count(row.unread),
  };
  for (const key of ['kind', 'project', 'label'] as const) {
    if (typeof row[key] === 'string') {
      room[key] = row[key] as string;
    }
  }
  for (const key of ['last_ts', 'archived_ms', 'unread_since_read', 'read_seq'] as const) {
    const value = wholeNumber(row[key]);
    if (value !== null) {
      room[key] = value;
    }
  }
  return room;
}

export function parseRoomSeat(value: unknown): LetibotRoomSeat | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const row = value as Record<string, unknown>;
  if (!isPresent(row.name)) {
    return null;
  }
  const text = (key: string): string => (typeof row[key] === 'string' ? (row[key] as string) : '');
  // A verdict the head did not send stays absent rather than false: an older head folded nothing,
  // and a client has to tell that from a head that measured the seat and said no.
  const verdict = (key: string): Record<string, boolean> =>
    typeof row[key] === 'boolean' ? { [key]: row[key] as boolean } : {};
  const children = wholeNumber(row.children_count);
  return {
    name: (row.name as string).trim(),
    id: text('id'),
    seat_id: text('seat_id'),
    kind: text('kind'),
    connected: row.connected === true,
    project: text('project'),
    label: text('label'),
    doing: text('doing'),
    box: text('box'),
    ...(isPresent(row.project_name) ? { project_name: (row.project_name as string).trim() } : {}),
    ...verdict('infra'),
    ...verdict('gone'),
    ...verdict('package'),
    ...(children === null ? {} : { children_count: children }),
    ...(isPresent(row.parent) ? { parent: (row.parent as string).trim() } : {}),
    ...parseSeatCapability(row),
  };
}

function parseRooms(data: unknown): LetibotRoom[] {
  const list = (data as { rooms?: unknown } | null)?.rooms;
  if (!Array.isArray(list)) {
    return [];
  }
  return list.map(parseRoom).filter((room): room is LetibotRoom => room !== null);
}

function parseRoomMessage(value: unknown): LetibotRoomMessage | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const row = value as Record<string, unknown>;
  const seq = wholeNumber(row.seq);
  if (seq === null) {
    return null;
  }
  const thread = wholeNumber(row.thread);
  const message: LetibotRoomMessage = {
    seq,
    ts: count(row.ts),
    author: isPresent(row.author) ? (row.author as string) : '',
    kind: isPresent(row.kind) ? (row.kind as string) : '',
    to: isPresent(row.to) ? (row.to as string) : null,
    thread,
    text: isPresent(row.text) ? (row.text as string) : '',
    ...attachmentsOf(row.attachments),
    ...(isPresent(row.say) ? { say: row.say as string } : {}),
    ...refsOf(row.refs),
  };
  const refs = parseRefs(row.refs);
  if (refs.length > 0) {
    message.refs = refs;
  }
  const reactions = parseReactions(row.reactions);
  if (reactions.length > 0) {
    message.reactions = reactions;
  }
  const pinned = row.pinned as { by?: unknown; ms?: unknown } | null | undefined;
  if (typeof pinned === 'object' && pinned !== null) {
    message.pinned = {
      by: isPresent(pinned.by) ? (pinned.by as string).trim() : '',
      ms: count(pinned.ms),
    };
  }
  if (isPresent(row.say)) {
    message.say = (row.say as string).trim();
  }
  return message;
}

function parseRefs(value: unknown): LetibotRoomRef[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter((ref): ref is Record<string, unknown> => typeof ref === 'object' && ref !== null)
    .filter((ref) => isPresent(ref.kind) && isPresent(ref.id))
    .map((ref) => ({ kind: (ref.kind as string).trim(), id: (ref.id as string).trim() }));
}

function parseReactions(value: unknown): LetibotRoomReaction[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter((r): r is Record<string, unknown> => typeof r === 'object' && r !== null)
    .filter((r) => isPresent(r.emoji))
    .map((r) => {
      const by = Array.isArray(r.by)
        ? r.by.filter((who): who is string => typeof who === 'string')
        : [];
      return {
        emoji: (r.emoji as string).trim(),
        count: wholeNumber(r.count) ?? by.length,
        by,
        mine: r.mine === true,
      };
    })
    .filter((r) => r.count > 0);
}

function parsePin(value: unknown): LetibotRoomPin | null {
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
    by: isPresent(row.by) ? (row.by as string).trim() : '',
    ms: count(row.ms),
    author: isPresent(row.author) ? (row.author as string) : '',
    ts: count(row.ts),
    text: typeof row.text === 'string' ? row.text : '',
  };
}

/** The refs a line names, `evidence` among them. Left out when there are none. */
function refsOf(value: unknown): { refs?: { kind: string; id: string }[] } {
  if (!Array.isArray(value)) {
    return {};
  }
  const list: { kind: string; id: string }[] = [];
  for (const item of value) {
    const r = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
    if (isPresent(r.kind) && isPresent(r.id)) {
      list.push({ kind: r.kind as string, id: r.id as string });
    }
  }
  return list.length > 0 ? { refs: list } : {};
}

function parseAttachment(value: unknown): LetibotRoomAttachment | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const a = value as Record<string, unknown>;
  if (!isRoomBlobId(a.id) || !isPresent(a.mime)) {
    return null;
  }
  const out: LetibotRoomAttachment = {
    id: a.id,
    mime: a.mime as string,
    name: typeof a.name === 'string' ? a.name : '',
    bytes: count(a.bytes),
  };
  const w = wholeNumber(a.w);
  const h = wholeNumber(a.h);
  if (w !== null && h !== null) {
    out.w = w;
    out.h = h;
  }
  return out;
}

/** The key is left out when there is nothing to carry, so a plain line keeps its seven keys. */
function attachmentsOf(value: unknown): { attachments?: LetibotRoomAttachment[] } {
  if (!Array.isArray(value)) {
    return {};
  }
  const list = value.map(parseAttachment).filter((a): a is LetibotRoomAttachment => a !== null);
  return list.length > 0 ? { attachments: list } : {};
}

/** The body's `attachments` as head-api takes them, or the refusal for a shape it would refuse. */
export function roomAttachments(
  value: unknown,
): { ok: true; list: { id: string; name?: string }[] } | LetibotRoomsFailure {
  if (value == null) {
    return { ok: true, list: [] };
  }
  if (!Array.isArray(value)) {
    return failure(400, 'invalid_attachments', 'attachments is an array of blob ids');
  }
  if (value.length > MAX_ROOM_ATTACHMENTS) {
    return failure(
      400,
      'invalid_attachments',
      `a line carries at most ${MAX_ROOM_ATTACHMENTS} attachments`,
    );
  }
  const list: { id: string; name?: string }[] = [];
  for (const item of value) {
    const id = typeof item === 'string' ? item : (item as { id?: unknown } | null)?.id;
    if (!isRoomBlobId(id)) {
      return failure(400, 'invalid_attachments', 'an attachment is a blob id from an upload');
    }
    const name = (item as { name?: unknown } | null)?.name;
    list.push(
      typeof name === 'string' && name.trim() !== '' ? { id, name: name.slice(0, 200) } : { id },
    );
  }
  return { ok: true, list };
}

/** The lines head-api answered, oldest first as it sends them; a row without a `seq` is not a row. */
function parseRoomMessages(data: unknown): { messages: LetibotRoomMessage[]; lastSeq: number } {
  const list = (data as { messages?: unknown } | null)?.messages;
  const rows = Array.isArray(list)
    ? list.map(parseRoomMessage).filter((m): m is LetibotRoomMessage => m !== null)
    : [];
  if (Array.isArray(list) && rows.length !== list.length) {
    logger.warn('[letibot] head-api answered a room without one of its lines', {
      kept: rows.length,
      given: list.length,
    });
  }
  const lastSeq = wholeNumber((data as { last_seq?: unknown } | null)?.last_seq);
  const newest = rows.reduce((max, row) => (row.seq > max ? row.seq : max), 0);
  return { messages: rows, lastSeq: lastSeq ?? newest };
}

/** A room id the route will put in a path: present, short, and one line with no spaces. */
export function roomPathRefusal(room: unknown): LetibotRoomsFailure | null {
  if (!isPresent(room)) {
    return failure(400, 'room_required', 'a room is required');
  }
  const trimmed = (room as string).trim();
  // Checked by code point, not by regex literal: a control character written inside a regex is its
  // own lint error, and this is a range test rather than a pattern.
  const dirty = Array.from(trimmed).some((char) => {
    const point = char.codePointAt(0) ?? 0;
    return char === ' ' || point <= 0x1f || point === 0x7f;
  });
  if (trimmed.length > MAX_ROOM_LENGTH || dirty) {
    return failure(400, 'room_invalid', 'a room is one short word, optionally project/<key>');
  }
  return null;
}

/** The room as the path names it, trimmed; `roomPathRefusal` has already said no when it is not. */
const roomPath = (room: string): string => room.trim();

const READ_KEYS = ['since', 'last', 'thread', 'before'] as const;
type ReadWindow = Partial<Record<(typeof READ_KEYS)[number], number>>;

/** The read query's numbers, or the refusal naming the one that is not a number. */
export function readQueryRefusal(query: {
  since?: unknown;
  last?: unknown;
  thread?: unknown;
  before?: unknown;
}): LetibotRoomsFailure | null {
  for (const key of READ_KEYS) {
    const value = query[key];
    if (value === undefined || value === '') {
      continue;
    }
    if (wholeNumber(value) === null) {
      return failure(400, 'bad_request', `${key} must be a whole number`);
    }
  }
  const last = wholeNumber(query.last);
  if (last !== null && (last === 0 || last > MAX_ROOM_PAGE)) {
    return failure(400, 'bad_request', `last is between 1 and ${MAX_ROOM_PAGE}`);
  }
  return null;
}

function messagesUrl(baseURL: string, room: string, query: ReadWindow): string {
  const params = new URLSearchParams();
  if (query.since != null) {
    params.set('since', String(query.since));
  }
  if (query.last != null) {
    params.set('last', String(query.last));
  }
  if (query.thread != null) {
    params.set('thread', String(query.thread));
  }
  if (query.before != null) {
    params.set('before', String(query.before));
  }
  const tail = params.toString();
  return `${baseURL}/rooms/${encodeURIComponent(room)}/messages${tail === '' ? '' : `?${tail}`}`;
}

/** The read window as numbers, once `readQueryRefusal` has said the query is one. */
function readWindow(
  query: Partial<Record<(typeof READ_KEYS)[number], number | string>>,
): ReadWindow {
  const window: ReadWindow = {};
  for (const key of READ_KEYS) {
    const value = query[key];
    if (value !== undefined && value !== '') {
      window[key] = wholeNumber(value) ?? undefined;
    }
  }
  return window;
}

/** The longest `read` passed on: a few hundred rooms' marks, never an unbounded query. */
export const MAX_READ_MARKS_LENGTH = 16_000;

/** The read marks as a query value, or null when there are none or they are not marks. */
export function readMarksQuery(read: unknown): string | null {
  if (typeof read !== 'string' || read === '' || read.length > MAX_READ_MARKS_LENGTH) {
    return null;
  }
  return /^[A-Za-z0-9%._/:,-]+$/.test(read) ? read : null;
}

/** Every room the operator's seat may read: the host room, every project room, and any it was invited into. */
export async function fetchLetibotRooms(
  deps: LetibotHeadDeps,
  request: LetibotRoomListRequest,
): Promise<LetibotRoomsResult> {
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return roomsTargetFailure(target);
  }
  const read = readMarksQuery(request.read);
  const answer: LetibotHeadAnswer | null = await headCall(
    deps,
    target.apiKey,
    `${target.baseURL}/rooms${read === null ? '' : `?read=${encodeURIComponent(read)}`}`,
    {
      method: 'GET',
    },
  );
  if (answer === null) {
    return failure(502, 'head_unreachable', 'letibot head-api is unreachable');
  }
  if (answer.status !== 200) {
    return roomsHeadFailure(answer.status, answer.data);
  }
  return { ok: true, rooms: parseRooms(answer.data) };
}

/**
 * The live seats the operator can dm, on every linked box. An older head answers 404, which the
 * client reads as "no people list" rather than as a broken rooms area.
 */
export async function fetchLetibotRoomWho(
  deps: LetibotHeadDeps,
  request: LetibotRoomWhoRequest,
): Promise<LetibotRoomWhoResult> {
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return roomsTargetFailure(target);
  }
  const answer: LetibotHeadAnswer | null = await headCall(
    deps,
    target.apiKey,
    `${target.baseURL}/rooms/who${seatFlag(request.all) ? '?all=1' : ''}`,
    { method: 'GET' },
  );
  if (answer === null) {
    return failure(502, 'head_unreachable', 'letibot head-api is unreachable');
  }
  if (answer.status !== 200) {
    return roomsHeadFailure(answer.status, answer.data);
  }
  const data = answer.data as { you?: unknown; seats?: unknown } | null;
  const seats = Array.isArray(data?.seats)
    ? data.seats.map(parseRoomSeat).filter((seat): seat is LetibotRoomSeat => seat !== null)
    : [];
  return { ok: true, you: isPresent(data?.you) ? (data?.you as string) : '', seats };
}

/**
 * One room's lines, oldest first. `since` reads after a `seq` (the tail), `last` keeps the newest N
 * (the window a chat opens with), `before` pages back under a `seq`, `thread` one thread by its
 * root `seq`. Reading moves no cursor: the room's `unread` does not fall because a chat looked.
 */
export async function readLetibotRoomMessages(
  deps: LetibotHeadDeps,
  request: LetibotRoomReadRequest,
): Promise<LetibotRoomReadResult> {
  const room = roomPathRefusal(request.room);
  if (room !== null) {
    return room;
  }
  const query = readQueryRefusal({
    since: request.since,
    last: request.last,
    thread: request.thread,
    before: request.before,
  });
  if (query !== null) {
    return query;
  }
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return roomsTargetFailure(target);
  }
  const answer: LetibotHeadAnswer | null = await headCall(
    deps,
    target.apiKey,
    messagesUrl(target.baseURL, roomPath(request.room), readWindow(request)),
    { method: 'GET' },
  );
  if (answer === null) {
    return failure(502, 'head_unreachable', 'letibot head-api is unreachable');
  }
  if (answer.status !== 200) {
    return roomsHeadFailure(answer.status, answer.data);
  }
  const { messages, lastSeq } = parseRoomMessages(answer.data);
  return { ok: true, messages, lastSeq };
}

/**
 * Say one line in a room, as the operator: head-api opens the operator seat on the coordinator, so
 * the author is `operator` whatever the body says, and the answer is the `seq` the room gave it.
 * A refusal is the room's — its code, its sentence — and nothing was said.
 */
export async function postLetibotRoomMessage(
  deps: LetibotHeadDeps,
  request: LetibotRoomPostRequest,
): Promise<LetibotRoomPostResult> {
  const room = roomPathRefusal(request.room);
  if (room !== null) {
    return room;
  }
  const text = typeof request.text === 'string' ? request.text : '';
  const attachments = roomAttachments(request.attachments);
  if (!attachments.ok) {
    return attachments;
  }
  if (text === '' && attachments.list.length === 0) {
    return failure(400, 'text_required', 'text is required');
  }
  const body: Record<string, unknown> = { text };
  if (attachments.list.length > 0) {
    body.attachments = attachments.list;
  }
  if (isPresent(request.to)) {
    body.to = request.to;
  }
  if (request.thread != null) {
    body.thread = request.thread;
  }
  if (isPresent(request.kind)) {
    body.kind = request.kind;
  }
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return roomsTargetFailure(target);
  }
  const answer: LetibotHeadAnswer | null = await headCall(
    deps,
    target.apiKey,
    `${target.baseURL}/rooms/${encodeURIComponent(roomPath(request.room))}/messages`,
    { method: 'POST', body },
  );
  if (answer === null) {
    return failure(502, 'head_unreachable', 'letibot head-api is unreachable');
  }
  if (answer.status !== 201 && answer.status !== 200) {
    return roomsHeadFailure(answer.status, answer.data);
  }
  const seq = wholeNumber((answer.data as { seq?: unknown } | null)?.seq);
  if (seq === null) {
    logger.warn('[letibot] head-api accepted a room line without a seq');
    return failure(502, 'head_error', 'letibot head-api accepted the line without a seq');
  }
  const unconfirmed = await confirmRoomLine(deps, target, {
    room: isPresent(request.to) ? DM_ROOM : roomPath(request.room),
    seq,
    text: text.trim(),
    attachments: attachments.list.map((a) => a.id),
  });
  if (unconfirmed !== null) {
    return unconfirmed;
  }
  return { ok: true, seq };
}

/** The dm room: a line with a `to` is stored there whatever room it was said from. */
const DM_ROOM = 'dm';

/**
 * A seq is success only once the room holds that seq as the operator's line with these words.
 * A replayed request id answers an older seq for a line never written: that is a failure.
 */
async function confirmRoomLine(
  deps: LetibotHeadDeps,
  target: { baseURL: string; apiKey: string },
  sent: { room: string; seq: number; text: string; attachments: string[] },
): Promise<LetibotRoomsFailure | null> {
  const answer: LetibotHeadAnswer | null = await headCall(
    deps,
    target.apiKey,
    messagesUrl(target.baseURL, sent.room, { since: Math.max(0, sent.seq - 1) }),
    { method: 'GET' },
  );
  if (answer === null || answer.status !== 200) {
    return failure(
      502,
      'room_unconfirmed',
      `the room answered #${sent.seq} but could not be read back: the line may not have been said`,
    );
  }
  const line = parseRoomMessages(answer.data).messages.find((m) => m.seq === sent.seq);
  const same =
    line != null &&
    line.author === 'operator' &&
    line.text.trim().startsWith(sent.text) &&
    sent.attachments.every((id) => line.text.includes(id));
  if (!same) {
    logger.warn(`[letibot] room answered #${sent.seq} for a line it does not hold`);
    return failure(
      502,
      'room_unconfirmed',
      `the room answered #${sent.seq}, which is not this line: it was not said`,
    );
  }
  return null;
}

/**
 * Put one picture in the coordinator's blob store: the raw bytes to head-api, which reads the type
 * from them and answers the attachment a line then names. A refusal is head-api's own.
 */
export async function uploadLetibotRoomBlob(
  deps: LetibotHeadDeps,
  request: LetibotRoomBlobUploadRequest,
): Promise<LetibotRoomBlobResult> {
  const bytes = request.bytes;
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
    return failure(400, 'empty_body', 'an upload needs a body');
  }
  if (bytes.length > MAX_ROOM_BLOB_BYTES) {
    return failure(
      413,
      'blob_too_large',
      `the room takes at most ${MAX_ROOM_BLOB_BYTES} bytes per file and this one is ${bytes.length}`,
    );
  }
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return roomsTargetFailure(target);
  }
  const headers: Record<string, string> = {
    authorization: `Bearer ${target.apiKey}`,
    accept: 'application/json',
    'content-type': 'application/octet-stream',
  };
  const name = typeof request.filename === 'string' ? request.filename.trim().slice(0, 200) : '';
  if (name !== '') {
    headers['x-filename'] = encodeURIComponent(name);
  }
  const fetchImpl = deps.fetchImpl ?? fetch;
  let status: number;
  let data: unknown;
  try {
    const response = await fetchImpl(`${target.baseURL}/rooms/blobs`, {
      method: 'POST',
      headers,
      body: Uint8Array.from(bytes),
      signal: AbortSignal.timeout(deps.timeoutMs ?? LETIBOT_ROOM_UPLOAD_TIMEOUT_MS),
    });
    status = response.status;
    data = await response.json().catch(() => null);
  } catch (error) {
    logger.warn(
      '[letibot] head-api room upload failed',
      error instanceof Error ? error.message : String(error),
    );
    return failure(502, 'head_unreachable', 'letibot head-api is unreachable');
  }
  if (status !== 201 && status !== 200) {
    return roomsHeadFailure(status, data);
  }
  const attachment = parseAttachment(data);
  if (attachment === null) {
    return failure(502, 'head_error', 'letibot head-api stored the file and named no blob');
  }
  return { ok: true, attachment };
}

/** One picture's bytes from the coordinator's blob store, streamed as head-api sends them. */
export async function fetchLetibotRoomBlob(
  deps: LetibotHeadDeps,
  request: LetibotRoomBlobRequest,
): Promise<LetibotMediaResult> {
  if (!isRoomBlobId(request.id)) {
    return failure(400, 'bad_blob_id', 'a blob id is required');
  }
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return roomsTargetFailure(target);
  }
  return openLetibotBytes(
    deps,
    target.apiKey,
    `${target.baseURL}/rooms/blobs/${request.id}`,
    request.signal,
  );
}

/**
 * Open the room stream: one `message` event per line said in the operator's rooms and a keepalive
 * comment every 15 s. The key goes out in the header and never comes back: what the caller gets is
 * the upstream response to read from, and the refusal is head-api's own, before any frame is sent.
 */
export async function openLetibotRoomEvents(
  deps: LetibotHeadDeps,
  request: LetibotRoomEventsRequest,
): Promise<LetibotRoomStreamResult> {
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return roomsTargetFailure(target);
  }
  const fetchImpl = deps.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(`${target.baseURL}/rooms/events`, {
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
    logger.warn('[letibot] room stream request failed', message);
    return failure(502, 'head_unreachable', 'letibot head-api is unreachable');
  }
  if (response.status !== 200) {
    const data = await response.json().catch(() => null);
    return roomsHeadFailure(response.status, data);
  }
  return { ok: true, response };
}

/**
 * The complete frames in a buffer, and what is still being written. A frame is only forwarded when
 * its blank line has arrived, so a keepalive comment can never be interleaved into half an event.
 * Carriage returns are line endings here, never part of a value: JSON escapes what is inside a
 * `data:` payload, so anything left is the stream's own break.
 */
export function splitSseFrames(buffer: string): { frames: string[]; rest: string } {
  const text = buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const parts = text.split('\n\n');
  const rest = parts.pop() ?? '';
  const frames = parts.filter((frame) => frame.trim() !== '');
  return { frames, rest };
}

/** The most bytes an emoji may be, as head-api counts them. */
export const MAX_EMOJI_BYTES = 16;
/** The longest search a route passes on. */
export const MAX_SEARCH_LENGTH = 200;

/** A line's `seq` from a body, or the refusal naming it. */
function seqRefusal(seq: unknown): LetibotRoomsFailure | null {
  return wholeNumber(seq) === null || wholeNumber(seq) === 0
    ? failure(400, 'bad_request', 'seq must be a line number')
    : null;
}

/** An emoji is 1-16 bytes with no whitespace: anything else is not one. */
export function emojiRefusal(emoji: unknown): LetibotRoomsFailure | null {
  if (typeof emoji !== 'string') {
    return failure(400, 'bad_emoji', 'an emoji is 1 to 16 bytes with no spaces');
  }
  const bytes = new TextEncoder().encode(emoji).length;
  if (bytes === 0 || bytes > MAX_EMOJI_BYTES || /\s/.test(emoji)) {
    return failure(400, 'bad_emoji', 'an emoji is 1 to 16 bytes with no spaces');
  }
  return null;
}

const markOn = (on: unknown): boolean => on !== false;

/** `{baseURL}/rooms/{room}/<tail>`: the room percent-encoded, as the messages route names it. */
const roomUrl = (baseURL: string, room: string, tail: string): string =>
  `${baseURL}/rooms/${encodeURIComponent(roomPath(room))}/${tail}`;

/** One room call that answers JSON, or our refusal for a head that did not answer. */
async function roomCall(
  deps: LetibotHeadDeps,
  request: LetibotRoomsRequest,
  url: (baseURL: string) => string,
  init: { method: 'GET' | 'POST'; body?: Record<string, unknown> },
): Promise<{ ok: true; data: unknown } | LetibotRoomsFailure> {
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return roomsTargetFailure(target);
  }
  const answer: LetibotHeadAnswer | null = await headCall(
    deps,
    target.apiKey,
    url(target.baseURL),
    init,
  );
  if (answer === null) {
    return failure(502, 'head_unreachable', 'letibot head-api is unreachable');
  }
  if (answer.status !== 200 && answer.status !== 201) {
    return roomsHeadFailure(answer.status, answer.data);
  }
  return { ok: true, data: answer.data };
}

/** The room's pinned lines, newest pin first. */
export async function fetchLetibotRoomPins(
  deps: LetibotHeadDeps,
  request: LetibotRoomsRequest & { room: string },
): Promise<LetibotRoomPinsResult> {
  const room = roomPathRefusal(request.room);
  if (room !== null) {
    return room;
  }
  const answer = await roomCall(deps, request, (base) => roomUrl(base, request.room, 'pins'), {
    method: 'GET',
  });
  if (!answer.ok) {
    return answer;
  }
  const list = (answer.data as { pins?: unknown } | null)?.pins;
  const pins = Array.isArray(list)
    ? list.map(parsePin).filter((pin): pin is LetibotRoomPin => pin !== null)
    : [];
  return { ok: true, pins };
}

/** Pin a line in its room, or take the pin off (`on: false`). */
export async function pinLetibotRoomLine(
  deps: LetibotHeadDeps,
  request: LetibotRoomMarkRequest,
): Promise<LetibotRoomPinResult> {
  const refusal = roomPathRefusal(request.room) ?? seqRefusal(request.seq);
  if (refusal !== null) {
    return refusal;
  }
  const seq = wholeNumber(request.seq) as number;
  const on = markOn(request.on);
  const answer = await roomCall(deps, request, (base) => roomUrl(base, request.room, 'pins'), {
    method: 'POST',
    body: { seq, on },
  });
  if (!answer.ok) {
    return answer;
  }
  const data = (answer.data ?? {}) as { room?: unknown; pinned?: unknown };
  return {
    ok: true,
    room: isPresent(data.room) ? (data.room as string) : roomPath(request.room),
    seq,
    pinned: typeof data.pinned === 'boolean' ? data.pinned : on,
  };
}

/** Add the operator's reaction to a line, or take it back (`on: false`). */
export async function reactLetibotRoomLine(
  deps: LetibotHeadDeps,
  request: LetibotRoomReactRequest,
): Promise<LetibotRoomReactResult> {
  const refusal =
    roomPathRefusal(request.room) ?? seqRefusal(request.seq) ?? emojiRefusal(request.emoji);
  if (refusal !== null) {
    return refusal;
  }
  const seq = wholeNumber(request.seq) as number;
  const answer = await roomCall(deps, request, (base) => roomUrl(base, request.room, 'reactions'), {
    method: 'POST',
    body: { seq, emoji: request.emoji as string, on: markOn(request.on) },
  });
  if (!answer.ok) {
    return answer;
  }
  const data = (answer.data ?? {}) as { room?: unknown; reactions?: unknown };
  return {
    ok: true,
    room: isPresent(data.room) ? (data.room as string) : roomPath(request.room),
    seq,
    reactions: parseReactions(data.reactions),
  };
}

/** The room's lines that hold `q`, newest first: the log is searched, not only the ring. */
export async function searchLetibotRoom(
  deps: LetibotHeadDeps,
  request: LetibotRoomSearchRequest,
): Promise<LetibotRoomReadResult> {
  const room = roomPathRefusal(request.room);
  if (room !== null) {
    return room;
  }
  const q = typeof request.q === 'string' ? request.q.trim() : '';
  if (q === '' || q.length > MAX_SEARCH_LENGTH) {
    return failure(400, 'invalid_query', `q is 1 to ${MAX_SEARCH_LENGTH} characters`);
  }
  const query = readQueryRefusal({ last: request.last });
  if (query !== null) {
    return query;
  }
  const params = new URLSearchParams({ q });
  const last = wholeNumber(request.last);
  if (last !== null) {
    params.set('last', String(last));
  }
  const answer = await roomCall(
    deps,
    request,
    (base) => roomUrl(base, request.room, `search?${params.toString()}`),
    { method: 'GET' },
  );
  if (!answer.ok) {
    return answer;
  }
  const { messages, lastSeq } = parseRoomMessages(answer.data);
  return { ok: true, messages, lastSeq };
}
