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
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { apiBaseUrl, request } from 'librechat-data-provider';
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
  /** What the line asks of its readers (`post`, `ask`, `blocker`, ...), from a newer head. */
  say?: string;
  /** The rows a line is about, `evidence` among them, from a newer head. */
  refs?: { kind: string; id: string }[];
};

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

/** The window a room opens with, and how much wider "load older" makes it each time. */
export const ROOM_PAGE = 50;
/** How often the room list is asked again while no live stream is open. */
export const ROOM_POLL_MS = 60_000;
/** The room's own cap on one line, in bytes — the same number the room refuses with. */
export const MAX_ROOM_TEXT_BYTES = 4000;
/** The `kind` words a post may name, in the order the composer offers them. */
export const ROOM_POST_KINDS = ['post', 'fyi', 'ask', 'blocker', 'decision', 'announce'] as const;

export type LetibotRoomWindow = { since?: number; last?: number; thread?: number | null };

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

export const letibotRoomWhoKey = (endpoint: string) => ['letibotRoomWho', endpoint];

export const letibotRoomWhoUrl = (endpoint: string) =>
  `${apiBaseUrl()}/api/letibot/rooms/who?endpoint=${encodeURIComponent(endpoint)}`;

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
  return `${apiBaseUrl()}/api/letibot/rooms/${encodeURIComponent(room)}/messages?${params.toString()}`;
};

export const letibotRoomPostUrl = (room: string) =>
  `${apiBaseUrl()}/api/letibot/rooms/${encodeURIComponent(room)}/messages`;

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

export async function fetchLetibotRoomWho(endpoint: string): Promise<LetibotRoomWhoResponse> {
  const response: { you?: string; seats?: LetibotSeat[] } = await request.get(
    letibotRoomWhoUrl(endpoint),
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
  options: { enabled?: boolean } = {},
) {
  return useQuery({
    queryKey: letibotRoomWhoKey(endpoint ?? ''),
    queryFn: () => fetchLetibotRoomWho(endpoint as string),
    enabled: Boolean(endpoint) && options.enabled !== false,
    retry: false,
    refetchOnWindowFocus: true,
    refetchInterval: ROOM_POLL_MS,
  });
}

/**
 * One room's newest lines, oldest first. `last` is the window and "load older" is that window
 * widened: `since` reads after a `seq`, which is how the tail comes in, not how history does.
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
