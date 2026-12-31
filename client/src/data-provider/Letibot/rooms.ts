/**
 * The data layer for the box's rooms: the room list of the operator's seat, one room's lines, and
 * one line said as the operator. Every call is owner-only — a key without the owner marker gets
 * `not_owner` back and the area is hidden rather than shown empty.
 *
 * Reading a room moves nothing on the room. The room counts `unread` from the operator principal's
 * cursor, which nothing here moves; the reader's own marks are kept by head-api and moved by the
 * ack a view sends (`readMarks.ts`), which is what `unread_since_read` counts from. What the live stream does mark
 * is the seat's *seen* set, the same marking the TUI's open room pane makes, and that is why the
 * stream is attached while the Rooms panel is open and not always: a follower that ran all the time
 * would mark lines the operator never looked at, everywhere else the seat shares that set.
 */
import { apiBaseUrl, request } from 'librechat-data-provider';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import type { LetibotSeatCapability } from './capability';

/** A room the operator's seat may read, with the counts a sidebar row shows. */
export type LetibotRoom = {
  room: string;
  members: number;
  last_seq: number;
  unread: number;
  /** A newer head names the room and dates its newest line; an older one sends only the four above. */
  kind?: string;
  project?: string;
  label?: string;
  last_ts?: number;
  archived_ms?: number;
  /** Lines from others after the reader's mark, counted by the head (capped at 100). */
  unread_since_read?: number;
  /** The mark that count started from: the head's kept one, or the one this browser sent. */
  read_seq?: number;
};

/** A live seat the operator can dm: `name` is its `name@box` handle, which a dm's `to` takes. */
export type LetibotSeat = LetibotSeatCapability & {
  name: string;
  id: string;
  seat_id: string;
  kind: string;
  connected: boolean;
  project: string;
  label: string;
  doing: string;
  box: string;
  /** What its agent is doing as the coordinator derives it (`rate_limited`, `stopped`, ...). */
  state?: string | null;
  can_act?: boolean | null;
  /** The project's name; `project` is the room key. Newer heads only. */
  project_name?: string;
  /**
   * The coordinator's verdicts the list folds by — the room's own machinery, a seat silent for a
   * day, and a session a seat started as a package. Absent from an older head, which sent none and
   * folded nothing, so the list has to be shown as it came.
   */
  infra?: boolean;
  gone?: boolean;
  package?: boolean;
  /** The seat that started this one, spelled exactly like `id`, so the two rows join. */
  parent?: string;
  /** How many sessions this one started: the badge a parent carries with its packages folded in. */
  children_count?: number;
};

export type LetibotRoomWhoResponse = { you: string; seats: LetibotSeat[] };

/**
 * One line of a room. `kind` is the AUTHOR's seat — `operator`, `session`, `external`, `harness` —
 * not the `kind` a post names; `thread` is its root `seq` for a reply and null on a line of its own.
 */
export type LetibotRoomMessage = {
  seq: number;
  ts: number;
  /** The room the line was said in; a pushed row carries it on a newer head. */
  room?: string;
  /** The line's own kind word (`post`, `announce`, ...); a newer head sends it. */
  say?: string;
  author: string;
  kind: string;
  to: string | null;
  thread: number | null;
  text: string;
  /** The pictures the line carries. Absent on a line with none, and from an older head. */
  attachments?: LetibotRoomAttachment[];
  /** The rows, asks and evidence the line is about. */
  refs?: LetibotRoomRef[];
  reactions?: LetibotReaction[];
  /** Present when the line is pinned in its room. */
  pinned?: { by: string; ms: number };
};

/** One picture a room line carries, by the sha256 id of its bytes in the coordinator's store. */
export type LetibotRoomAttachment = {
  id: string;
  mime: string;
  name: string;
  bytes: number;
  w?: number;
  h?: number;
};

/** What a line names a picture by: its id, and the name the words carry as alt text. */
export type LetibotRoomAttachmentRef = { id: string; name?: string };

/** One thing a line points at: `todo` (`<seat id>#<row>`), `queue`, `ask` or `evidence`. */
export type LetibotRoomRef = { kind: string; id: string };

/** One reaction on a line: who gave it, and whether the operator did. */
export type LetibotReaction = { emoji: string; count: number; by: string[]; mine: boolean };

/** One pinned line, newest pin first. */
export type LetibotRoomPin = {
  seq: number;
  by: string;
  ms: number;
  author: string;
  ts: number;
  text: string;
};

/**
 * A pin or reaction change on one line, as the rooms stream says it, whoever made it. `pinned` null
 * is unpinned; `reactions` is the line's whole list. A newer head adds the pinned line's words.
 */
export type LetibotRoomMark = {
  room: string;
  seq: number;
  pinned: { by: string; ms: number; author?: string; ts?: number; text?: string } | null;
  reactions: LetibotReaction[];
};

/** The reactions a line menu offers in one tap. */
export const QUICK_REACTIONS = [
  '\u{1F44D}',
  '\u2705',
  '\u{1F440}',
  '\u2764\uFE0F',
  '\u2753',
] as const;

export type LetibotRoomsResponse = { rooms: LetibotRoom[] };
export type LetibotRoomMessagesResponse = { messages: LetibotRoomMessage[]; last_seq: number };
export type LetibotRoomPosted = { seq: number };

/** The window a room opens with, and one "load older" page. */
export const ROOM_PAGE = 50;
/** How often the room list is asked again while no live stream is open. */
export const ROOM_POLL_MS = 60_000;
/** The room's own cap on one line, in bytes — the same number the room refuses with. */
export const MAX_ROOM_TEXT_BYTES = 4000;
/** The `kind` words a post may name, in the order the composer offers them. */
export const ROOM_POST_KINDS = ['post', 'fyi', 'ask', 'blocker', 'decision', 'announce'] as const;

export type LetibotRoomWindow = {
  since?: number;
  last?: number;
  thread?: number | null;
  /** Only lines older than this `seq`: one page back. A head that predates it ignores it. */
  before?: number;
};

export const letibotRoomsKey = (endpoint: string) => ['letibotRooms', endpoint];

export const letibotRoomMessagesKey = (endpoint: string, room: string, thread: number | null) => [
  'letibotRoomMessages',
  endpoint,
  room,
  thread,
];

export const letibotRoomsUrl = (endpoint: string, read = '') =>
  `${apiBaseUrl()}/api/letibot/rooms?endpoint=${encodeURIComponent(endpoint)}${
    read === '' ? '' : `&read=${encodeURIComponent(read)}`
  }`;

export const letibotRoomWhoKey = (endpoint: string, all = false) => [
  'letibotRoomWho',
  endpoint,
  all ? 'all' : 'default',
];

/** `all=1` asks for what the head folds out of its default list: its machinery and a day-silent seat. */
export const letibotRoomWhoUrl = (endpoint: string, all = false) =>
  `${apiBaseUrl()}/api/letibot/rooms/who?endpoint=${encodeURIComponent(endpoint)}${
    all ? '&all=1' : ''
  }`;

/** The dm room's window: every conversation the operator has, newest lines. */
export const DM_ROOM = 'dm';
export const DM_PAGE = 200;

/** The room id goes in the path percent-encoded: `project/<key>` holds a slash of its own. */
export const letibotRoomMessagesUrl = (
  endpoint: string,
  room: string,
  window: LetibotRoomWindow,
) => {
  const params = new URLSearchParams({ endpoint });
  if (window.since != null) {
    params.set('since', String(window.since));
  }
  if (window.last != null) {
    params.set('last', String(window.last));
  }
  if (window.thread != null) {
    params.set('thread', String(window.thread));
  }
  if (window.before != null) {
    params.set('before', String(window.before));
  }
  return `${apiBaseUrl()}/api/letibot/rooms/${encodeURIComponent(room)}/messages?${params.toString()}`;
};

export const letibotRoomPostUrl = (room: string) =>
  `${apiBaseUrl()}/api/letibot/rooms/${encodeURIComponent(room)}/messages`;

/** The room's own caps: four pictures a line, 8 MiB each. */
export const MAX_ROOM_ATTACHMENTS = 4;
export const MAX_ROOM_BLOB_BYTES = 8 * 1024 * 1024;

export const letibotRoomBlobsUrl = (endpoint: string) =>
  `${apiBaseUrl()}/api/letibot/rooms/blobs?endpoint=${encodeURIComponent(endpoint)}`;

/** One picture's bytes. The app reads it with its own credentials (`useMediaSrc`). */
export const letibotRoomBlobUrl = (endpoint: string, id: string) =>
  `${apiBaseUrl()}/api/letibot/rooms/blobs/${id}?endpoint=${encodeURIComponent(endpoint)}`;

export const letibotRoomPinsKey = (endpoint: string, room: string) => [
  'letibotRoomMessages',
  endpoint,
  room,
  'pins',
];

export const letibotRoomSearchKey = (endpoint: string, room: string, q: string) => [
  'letibotRoomSearch',
  endpoint,
  room,
  q,
];

const roomStem = (room: string) => `${apiBaseUrl()}/api/letibot/rooms/${encodeURIComponent(room)}`;

export const letibotRoomPinsUrl = (endpoint: string, room: string) =>
  `${roomStem(room)}/pins?endpoint=${encodeURIComponent(endpoint)}`;

export const letibotRoomPinPostUrl = (room: string) => `${roomStem(room)}/pins`;

export const letibotRoomReactionsUrl = (room: string) => `${roomStem(room)}/reactions`;

/** How many hits a search shows. */
export const ROOM_SEARCH_PAGE = 50;

export const letibotRoomSearchUrl = (endpoint: string, room: string, q: string) => {
  const params = new URLSearchParams({ endpoint, q, last: String(ROOM_SEARCH_PAGE) });
  return `${roomStem(room)}/search?${params.toString()}`;
};

/** The live stream of every line said in these rooms; the token rides in the header, never here. */
export const letibotRoomEventsUrl = (endpoint: string) =>
  `${apiBaseUrl()}/api/letibot/rooms/events?endpoint=${encodeURIComponent(endpoint)}`;

/** A refusal as the route answers it: the room's own code and sentence, or ours under the same shape. */
export type LetibotRoomRefusal = { code: string; message: string };

/** The code and sentence of a failed rooms call, from the body the route wrote. */
export function roomRefusal(error: unknown): LetibotRoomRefusal {
  const body = (error as { response?: { data?: { error?: unknown } } } | null)?.response?.data
    ?.error as LetibotRoomRefusal | string | undefined;
  if (typeof body === 'string') {
    // A route that answered with a bare sentence instead of the pair still said something.
    return { code: '', message: body.trim() };
  }
  const code = typeof body?.code === 'string' ? body.code : '';
  const message = typeof body?.message === 'string' ? body.message : '';
  return { code, message };
}

/** One line's length in the unit the room counts: UTF-8 bytes, not characters. */
export function roomTextBytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * The room's own sentence for a line over its cap, with the real count in it. Said here before the
 * line is sent, in the room's words and not a localized pair of ours: the operator reads the same
 * sentence in the TUI, and a chat that hits the cap should read the fix the room offers.
 */
export function roomTooLongMessage(bytes: number): string {
  return (
    `a message is at most ${MAX_ROOM_TEXT_BYTES} bytes and this is ${bytes} - say it shorter, ` +
    'or file the long part as a row and send its id'
  );
}

/** Why this line may not be said yet, or null when it may: the cap is the only thing checked here. */
export function roomTextRefusal(text: string): string | null {
  const bytes = roomTextBytes(text);
  return bytes > MAX_ROOM_TEXT_BYTES ? roomTooLongMessage(bytes) : null;
}

export async function fetchLetibotRooms(
  endpoint: string,
  read = '',
): Promise<LetibotRoomsResponse> {
  const response: { rooms?: LetibotRoom[] } = await request.get(letibotRoomsUrl(endpoint, read));
  return { rooms: response?.rooms ?? [] };
}

export async function fetchLetibotRoomWho(
  endpoint: string,
  all = false,
): Promise<LetibotRoomWhoResponse> {
  const response: { you?: string; seats?: LetibotSeat[] } = await request.get(
    letibotRoomWhoUrl(endpoint, all),
  );
  return { you: response?.you ?? '', seats: response?.seats ?? [] };
}

export async function fetchLetibotRoomMessages(
  endpoint: string,
  room: string,
  window: LetibotRoomWindow,
): Promise<LetibotRoomMessagesResponse> {
  const response: { messages?: LetibotRoomMessage[]; last_seq?: number } = await request.get(
    letibotRoomMessagesUrl(endpoint, room, window),
  );
  return {
    messages: response?.messages ?? [],
    last_seq: typeof response?.last_seq === 'number' ? response.last_seq : 0,
  };
}

export type LetibotRoomLine = {
  text: string;
  to?: string;
  thread?: number | null;
  kind?: string;
  attachments?: LetibotRoomAttachmentRef[];
};

/** Put one picture in the room's store; the answer is what a line then names. */
export async function uploadLetibotRoomBlob(
  endpoint: string,
  file: Blob,
  name: string,
): Promise<LetibotRoomAttachment> {
  const form = new FormData();
  form.append('file', file, name);
  const response: LetibotRoomAttachment = await request.postMultiPart(
    letibotRoomBlobsUrl(endpoint),
    form,
  );
  return response;
}

export async function postLetibotRoomMessage(
  endpoint: string,
  room: string,
  line: LetibotRoomLine,
): Promise<LetibotRoomPosted> {
  const body: Record<string, unknown> = { endpoint, text: line.text };
  if (line.attachments != null && line.attachments.length > 0) {
    body.attachments = line.attachments;
  }
  if (line.to) {
    body.to = line.to;
  }
  if (line.thread != null) {
    body.thread = line.thread;
  }
  if (line.kind && line.kind !== 'post') {
    body.kind = line.kind;
  }
  const response: { seq?: number } = await request.post(letibotRoomPostUrl(room), body);
  return { seq: typeof response?.seq === 'number' ? response.seq : 0 };
}

/**
 * Every room the operator's seat may read. `read` is this browser's marks, asked for at fetch time
 * so a room just read counts from where it was left.
 */
export function useLetibotRoomsQuery(
  endpoint: string | null | undefined,
  options: { enabled?: boolean; read?: () => string } = {},
) {
  return useQuery({
    queryKey: letibotRoomsKey(endpoint ?? ''),
    queryFn: () => fetchLetibotRooms(endpoint as string, options.read?.() ?? ''),
    enabled: Boolean(endpoint) && options.enabled !== false,
    retry: false,
    refetchOnWindowFocus: true,
    refetchInterval: ROOM_POLL_MS,
  });
}

/** The live seats on every linked box. An older head has no such route: the error says 404. */
export function useLetibotRoomWhoQuery(
  endpoint: string | null | undefined,
  options: { enabled?: boolean; all?: boolean } = {},
) {
  const all = options.all === true;
  return useQuery({
    queryKey: letibotRoomWhoKey(endpoint ?? '', all),
    queryFn: () => fetchLetibotRoomWho(endpoint as string, all),
    enabled: Boolean(endpoint) && options.enabled !== false,
    retry: false,
    refetchOnWindowFocus: true,
    refetchInterval: ROOM_POLL_MS,
  });
}

/**
 * One room's newest lines, oldest first. `last` is the window; "load older" pages back with
 * `before` beside it, so this window stays the one the live stream fills.
 */
export function useLetibotRoomMessagesQuery(
  endpoint: string | null | undefined,
  room: string | null,
  window: { last: number; thread?: number | null },
  options: { enabled?: boolean } = {},
) {
  const thread = window.thread ?? null;
  return useQuery({
    queryKey: [...letibotRoomMessagesKey(endpoint ?? '', room ?? '', thread), window.last],
    queryFn: () =>
      fetchLetibotRoomMessages(endpoint as string, room as string, {
        last: window.last,
        thread,
      }),
    enabled: Boolean(endpoint) && Boolean(room) && options.enabled !== false,
    retry: false,
  });
}

/**
 * Say one line in a room. The author is the operator: head-api opens the operator's own seat on the
 * coordinator, so no field of the body names anyone else. A dm is a line in the `dm` room with a
 * `to`; a room's composer never sends one.
 */
export function usePostLetibotRoomMessage(endpoint: string | null | undefined, room: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (line: LetibotRoomLine) => postLetibotRoomMessage(endpoint as string, room, line),
    onSuccess: () => {
      // The line is in every room view at once: the row here, and the count in the list.
      queryClient.invalidateQueries({ queryKey: ['letibotRoomMessages', endpoint, room] });
      queryClient.invalidateQueries({ queryKey: letibotRoomsKey(endpoint ?? '') });
    },
  });
}

/** A `todo` ref's id is `<seat id>#<row words>`; the seat id never holds a `#`. */
export function todoRefParts(id: string): { seatId: string; content: string } | null {
  const at = id.indexOf('#');
  if (at <= 0) {
    return null;
  }
  return { seatId: id.slice(0, at), content: id.slice(at + 1) };
}

export async function fetchLetibotRoomPins(
  endpoint: string,
  room: string,
): Promise<{ pins: LetibotRoomPin[] }> {
  const response: { pins?: LetibotRoomPin[] } = await request.get(
    letibotRoomPinsUrl(endpoint, room),
  );
  return { pins: response?.pins ?? [] };
}

export async function searchLetibotRoom(
  endpoint: string,
  room: string,
  q: string,
): Promise<LetibotRoomMessagesResponse> {
  const response: { messages?: LetibotRoomMessage[]; last_seq?: number } = await request.get(
    letibotRoomSearchUrl(endpoint, room, q),
  );
  return {
    messages: response?.messages ?? [],
    last_seq: typeof response?.last_seq === 'number' ? response.last_seq : 0,
  };
}

/** The room's pinned lines, newest pin first. A head without pins answers 404: no strip. */
export function useLetibotRoomPinsQuery(
  endpoint: string | null | undefined,
  room: string | null,
  options: { enabled?: boolean } = {},
) {
  return useQuery({
    queryKey: letibotRoomPinsKey(endpoint ?? '', room ?? ''),
    queryFn: () => fetchLetibotRoomPins(endpoint as string, room as string),
    enabled: Boolean(endpoint) && Boolean(room) && options.enabled !== false,
    retry: false,
  });
}

/** The room's lines that hold `q`, newest first; the log is searched, not only what is loaded. */
export function useLetibotRoomSearchQuery(
  endpoint: string | null | undefined,
  room: string | null,
  q: string,
) {
  return useQuery({
    queryKey: letibotRoomSearchKey(endpoint ?? '', room ?? '', q),
    queryFn: () => searchLetibotRoom(endpoint as string, room as string, q),
    enabled: Boolean(endpoint) && Boolean(room) && q.trim() !== '',
    retry: false,
  });
}

/** Pin or unpin a line. The pin is the room's: every reader of the room sees it. */
export function usePinLetibotRoomLine(endpoint: string | null | undefined, room: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ seq, on }: { seq: number; on: boolean }) =>
      request.post(letibotRoomPinPostUrl(room), { endpoint, seq, on }) as Promise<unknown>,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['letibotRoomMessages', endpoint, room] });
    },
  });
}

/** Add or take back the operator's reaction on a line. */
export function useReactLetibotRoomLine(endpoint: string | null | undefined, room: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ seq, emoji, on }: { seq: number; emoji: string; on: boolean }) =>
      request.post(letibotRoomReactionsUrl(room), { endpoint, seq, emoji, on }) as Promise<unknown>,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['letibotRoomMessages', endpoint, room] });
    },
  });
}

/** A `mark` event's data, or null when it is not one. */
export function parseRoomMark(data: unknown): LetibotRoomMark | null {
  let value: unknown = data;
  if (typeof data === 'string') {
    try {
      value = JSON.parse(data);
    } catch {
      return null;
    }
  }
  const mark = value as Partial<LetibotRoomMark> | null;
  if (
    mark == null ||
    typeof mark.room !== 'string' ||
    typeof mark.seq !== 'number' ||
    !Array.isArray(mark.reactions) ||
    (mark.pinned !== null && typeof mark.pinned?.by !== 'string')
  ) {
    return null;
  }
  return {
    room: mark.room,
    seq: mark.seq,
    pinned: mark.pinned ?? null,
    reactions: mark.reactions,
  };
}

/** A line with the mark's pin and reactions written into it: the mark is the line's whole state. */
function markedLine(line: LetibotRoomMessage, mark: LetibotRoomMark): LetibotRoomMessage {
  const next: LetibotRoomMessage = { ...line, reactions: mark.reactions };
  if (mark.pinned != null) {
    next.pinned = { by: mark.pinned.by, ms: mark.pinned.ms };
  } else {
    delete next.pinned;
  }
  return next;
}

/**
 * A cached read of lines with the mark's own line rewritten; the read itself when the line is not in
 * it. `found` keeps the line that was marked, for a pin an older head sent without its words.
 */
function markInRead(
  data: LetibotRoomMessagesResponse | undefined,
  mark: LetibotRoomMark,
  found: { line?: LetibotRoomMessage },
): LetibotRoomMessagesResponse | undefined {
  const at = data?.messages.findIndex((message) => message.seq === mark.seq) ?? -1;
  if (data == null || at < 0) {
    return data;
  }
  found.line = data.messages[at];
  const messages = data.messages.slice();
  messages[at] = markedLine(data.messages[at], mark);
  return { ...data, messages };
}

/**
 * Apply a mark to what is cached: the line's reactions and pin in every loaded window of its room,
 * in the room's open searches, and in the room's pins strip. A line not loaded changes no read; the
 * strip still takes the pin from the mark's own words, and is reread only when an older head sent
 * none and none are loaded.
 */
export function applyRoomMark(queryClient: QueryClient, endpoint: string, mark: LetibotRoomMark) {
  const found: { line?: LetibotRoomMessage } = {};
  queryClient.setQueriesData<LetibotRoomMessagesResponse>(
    {
      queryKey: ['letibotRoomMessages', endpoint, mark.room],
      predicate: (query) => query.queryKey[3] !== 'pins',
    },
    (data) => markInRead(data, mark, found),
  );
  /* A search holds hits read off the room's log, under its query on the words asked: its hit is the
   * same line, so the mark lands there too and the hits change where they stand. */
  queryClient.setQueriesData<LetibotRoomMessagesResponse>(
    { queryKey: ['letibotRoomSearch', endpoint, mark.room] },
    (data) => markInRead(data, mark, found),
  );

  const pinsKey = letibotRoomPinsKey(endpoint, mark.room);
  const pins = queryClient.getQueryData<{ pins: LetibotRoomPin[] }>(pinsKey);
  if (pins == null) {
    return;
  }
  const rest = pins.pins.filter((pin) => pin.seq !== mark.seq);
  if (mark.pinned == null) {
    if (rest.length !== pins.pins.length) {
      queryClient.setQueryData(pinsKey, { pins: rest });
    }
    return;
  }
  const author = mark.pinned.author ?? found.line?.author;
  const text = mark.pinned.text ?? found.line?.text;
  if (author == null || text == null) {
    queryClient.invalidateQueries({ queryKey: pinsKey });
    return;
  }
  const pin: LetibotRoomPin = {
    seq: mark.seq,
    by: mark.pinned.by,
    ms: mark.pinned.ms,
    author,
    ts: mark.pinned.ts ?? found.line?.ts ?? 0,
    text,
  };
  queryClient.setQueryData(pinsKey, {
    pins: [pin, ...rest].sort((a, b) => b.ms - a.ms),
  });
}

/** The read marks the head keeps for this key; `null` when the head keeps none (an older head). */
export async function fetchLetibotReadMarks(
  endpoint: string,
): Promise<Record<string, number> | null> {
  try {
    const response: { marks?: Record<string, number> } = await request.get(
      `${apiBaseUrl()}/api/letibot/rooms/read?endpoint=${encodeURIComponent(endpoint)}`,
    );
    return response?.marks ?? {};
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status;
    if (status === 404) {
      return null;
    }
    throw error;
  }
}

/** The ack: move marks forward on the head, answer all of them; `null` on an older head. */
export async function postLetibotReadMarks(
  endpoint: string,
  marks: Record<string, number>,
): Promise<Record<string, number> | null> {
  try {
    const response: { marks?: Record<string, number> } = await request.post(
      `${apiBaseUrl()}/api/letibot/rooms/read`,
      { endpoint, marks },
    );
    return response?.marks ?? {};
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status;
    if (status === 404) {
      return null;
    }
    throw error;
  }
}
