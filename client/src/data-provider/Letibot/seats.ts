/**
 * The coordinator's seats in the sidebar: the roster across boxes with each seat's open board rows,
 * one seat's board, and the operator's direct-message thread with it. Every call is owner-only — a
 * key without the owner marker gets `not_owner` back and the area is hidden rather than shown empty.
 *
 * Reading moves nothing. The live stream is the only thing that marks what the operator's seat has
 * seen, so it is attached while the Boards panel is open and not after it closes.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiBaseUrl, request } from 'librechat-data-provider';
import type { LetibotSeatCapability } from './capability';

/** One row of a seat's board, as head-api's `todos` tool shows it. */
export type LetibotSeatTodo = {
  content: string;
  status: string;
  by: string;
  /** The condition that makes the row due, or null for an ordinary row. */
  when: unknown;
  /** What the row waits for: another row, a child, a job, the operator, ... */
  needs: LetibotSeatNeed[];
};

/** One wait: an `operator` one carries its question's options, an `answered` one the reply. */
export type LetibotSeatNeed = {
  kind: string;
  content: string;
  options?: string[];
  reply?: string;
  /** What the wait points at: a session id, a queue row, a job handle. */
  ref?: string;
  /** A `todo` wait's other seat. */
  seat?: string;
  /** When an `external` wait began. */
  since_ms?: number;
};

/** The question a row waits on the operator for: its words and the options it offers. */
export type LetibotSeatQuestion = { question: string; options: string[] };

/** The open questions a row waits on the operator for, in the board's order. */
export function openQuestions(todo: LetibotSeatTodo): LetibotSeatQuestion[] {
  return todo.needs
    .filter((need) => need.kind === 'operator' && need.content !== '')
    .map((need) => ({ question: need.content, options: need.options ?? [] }));
}

/** The waits a row shows as `waiting on:` words: a question for the operator is drawn on its own. */
export function otherWaits(todo: LetibotSeatTodo): LetibotSeatNeed[] {
  return todo.needs.filter((need) => need.kind !== 'operator' && need.kind !== 'answered');
}

/** Whether the operator wrote the row: only such a row is moved from here. */
export const seatTodoIsMine = (todo: LetibotSeatTodo): boolean => todo.by === 'operator';

/** A finished row: done or struck off. */
export const seatTodoIsDone = (todo: LetibotSeatTodo): boolean =>
  todo.status === 'completed' || todo.status === 'cancelled';

/** One answer, as `POST …/todos/answer` takes it: a 1-based `choice` or free `text`. */
export type LetibotSeatAnswer =
  | { content: string; question: string; choice: number }
  | { content: string; question: string; text: string };

export type LetibotSeatAnswered = { already: boolean; reply: string };
export type LetibotSeatMove = { content: string; status: string };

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
  subagent?: boolean;
  /** When the board was last written; absent from an older head. */
  updated_ms?: number;
  project?: string;
  /** The coordinator's derived state (`unknown` when its daemon sent no facts) and its words. */
  state?: string | null;
  says?: string;
};

/** One line of the operator's DM thread with a seat. */
export type LetibotSeatMessage = {
  seq: number;
  ts: number;
  author: string;
  kind: string;
  to: string | null;
  thread: number | null;
  text: string;
};

export type LetibotSeatsResponse = { seats: LetibotSeat[] };
export type LetibotSeatTodosResponse = {
  seat: string;
  rows: LetibotSeatTodo[];
  updated_ms: number | null;
};
export type LetibotSeatMessagesResponse = { messages: LetibotSeatMessage[]; last_seq: number };
export type LetibotSeatPosted = { seq: number };

/** How often the roster is asked again while no live stream is open. */
export const SEATS_POLL_MS = 60_000;

export const letibotSeatsKey = (endpoint: string) => ['letibotSeats', endpoint];
export const letibotSeatTodosKey = (endpoint: string, seatId: string) => [
  'letibotSeatTodos',
  endpoint,
  seatId,
];
export const letibotSeatMessagesKey = (endpoint: string, seatId: string) => [
  'letibotSeatMessages',
  endpoint,
  seatId,
];

export const letibotSeatsUrl = (endpoint: string, all = false) => {
  const params = new URLSearchParams({ endpoint });
  if (all) {
    params.set('all', '1');
  }
  return `${apiBaseUrl()}/api/letibot/seats?${params.toString()}`;
};

/** A seat id holds a `/` of its own, so it goes in the path percent-encoded. */
export const letibotSeatTodosUrl = (endpoint: string, seatId: string, all = false) => {
  const params = new URLSearchParams({ endpoint });
  if (all) {
    params.set('all', '1');
  }
  return `${apiBaseUrl()}/api/letibot/seats/${encodeURIComponent(seatId)}/todos?${params.toString()}`;
};

export const letibotSeatMessagesUrl = (
  endpoint: string,
  seatId: string,
  window: { since?: number; last?: number } = {},
) => {
  const params = new URLSearchParams({ endpoint });
  if (window.since != null) {
    params.set('since', String(window.since));
  }
  if (window.last != null) {
    params.set('last', String(window.last));
  }
  return `${apiBaseUrl()}/api/letibot/seats/${encodeURIComponent(seatId)}/messages?${params.toString()}`;
};

export const letibotSeatTodoPostUrl = (seatId: string) =>
  `${apiBaseUrl()}/api/letibot/seats/${encodeURIComponent(seatId)}/todos`;

export const letibotSeatAnswerUrl = (seatId: string) =>
  `${apiBaseUrl()}/api/letibot/seats/${encodeURIComponent(seatId)}/todos/answer`;

export const letibotSeatMoveUrl = (seatId: string) =>
  `${apiBaseUrl()}/api/letibot/seats/${encodeURIComponent(seatId)}/todos`;

export const letibotSeatPostUrl = (seatId: string) =>
  `${apiBaseUrl()}/api/letibot/seats/${encodeURIComponent(seatId)}/messages`;

/** The live stream of DMs and board changes; the token rides in the header, never here. */
export const letibotSeatEventsUrl = (endpoint: string) =>
  `${apiBaseUrl()}/api/letibot/seats/events?endpoint=${encodeURIComponent(endpoint)}`;

/** A refusal as the route answers it: head-api's own code and sentence, or ours under the same shape. */
export type LetibotSeatRefusal = { code: string; message: string };

/** The code and sentence of a failed seats call, from the body the route wrote. */
export function seatRefusal(error: unknown): LetibotSeatRefusal {
  const body = (error as { response?: { data?: { error?: unknown } } } | null)?.response?.data
    ?.error as LetibotSeatRefusal | string | undefined;
  if (typeof body === 'string') {
    return { code: '', message: body.trim() };
  }
  const code = typeof body?.code === 'string' ? body.code : '';
  const message = typeof body?.message === 'string' ? body.message : '';
  return { code, message };
}

export async function fetchLetibotSeats(endpoint: string): Promise<LetibotSeatsResponse> {
  const response: { seats?: LetibotSeat[] } = await request.get(letibotSeatsUrl(endpoint));
  return { seats: response?.seats ?? [] };
}

export async function fetchLetibotSeatTodos(
  endpoint: string,
  seatId: string,
  all = false,
): Promise<LetibotSeatTodosResponse> {
  const response: { seat?: string; rows?: LetibotSeatTodo[]; updated_ms?: number | null } =
    await request.get(letibotSeatTodosUrl(endpoint, seatId, all));
  return {
    seat: response?.seat ?? seatId,
    rows: response?.rows ?? [],
    updated_ms: typeof response?.updated_ms === 'number' ? response.updated_ms : null,
  };
}

export async function fetchLetibotSeatMessages(
  endpoint: string,
  seatId: string,
  window: { since?: number; last?: number } = {},
): Promise<LetibotSeatMessagesResponse> {
  const response: { messages?: LetibotSeatMessage[]; last_seq?: number } = await request.get(
    letibotSeatMessagesUrl(endpoint, seatId, window),
  );
  return {
    messages: response?.messages ?? [],
    last_seq: typeof response?.last_seq === 'number' ? response.last_seq : 0,
  };
}

export async function postLetibotSeatMessage(
  endpoint: string,
  seatId: string,
  text: string,
): Promise<LetibotSeatPosted> {
  const response: { seq?: number } = await request.post(letibotSeatPostUrl(seatId), {
    endpoint,
    text,
  });
  return { seq: typeof response?.seq === 'number' ? response.seq : 0 };
}

export async function answerLetibotSeatTodo(
  endpoint: string,
  seatId: string,
  answer: LetibotSeatAnswer,
): Promise<LetibotSeatAnswered> {
  const response: { already?: boolean; reply?: string } = await request.post(
    letibotSeatAnswerUrl(seatId),
    { endpoint, ...answer },
  );
  return {
    already: response?.already === true,
    reply: typeof response?.reply === 'string' ? response.reply : '',
  };
}

export async function moveLetibotSeatTodo(
  endpoint: string,
  seatId: string,
  move: LetibotSeatMove,
): Promise<void> {
  await request.patch(letibotSeatMoveUrl(seatId), { endpoint, ...move });
}

/** Every seat the coordinator knows, with its live state and open board rows. */
export function useLetibotSeatsQuery(
  endpoint: string | null | undefined,
  options: { enabled?: boolean } = {},
) {
  return useQuery({
    queryKey: letibotSeatsKey(endpoint ?? ''),
    queryFn: () => fetchLetibotSeats(endpoint as string),
    enabled: Boolean(endpoint) && options.enabled !== false,
    retry: false,
    refetchOnWindowFocus: true,
    refetchInterval: SEATS_POLL_MS,
  });
}

/** One seat's board as the `todos` tool shows it; `all` adds the finished rows. */
export function useLetibotSeatTodosQuery(
  endpoint: string | null | undefined,
  seatId: string | null,
  options: { enabled?: boolean; all?: boolean } = {},
) {
  const all = options.all === true;
  return useQuery({
    queryKey: [...letibotSeatTodosKey(endpoint ?? '', seatId ?? ''), all ? 'all' : 'open'],
    queryFn: () => fetchLetibotSeatTodos(endpoint as string, seatId as string, all),
    /* Showing the finished rows keeps the open ones on screen until the longer list lands. */
    keepPreviousData: true,
    enabled: Boolean(endpoint) && Boolean(seatId) && options.enabled !== false,
    retry: false,
    refetchOnWindowFocus: true,
  });
}

/** The operator's DM thread with one seat, oldest first. */
export function useLetibotSeatMessagesQuery(
  endpoint: string | null | undefined,
  seatId: string | null,
  options: { enabled?: boolean } = {},
) {
  return useQuery({
    queryKey: letibotSeatMessagesKey(endpoint ?? '', seatId ?? ''),
    queryFn: () => fetchLetibotSeatMessages(endpoint as string, seatId as string, { last: 100 }),
    enabled: Boolean(endpoint) && Boolean(seatId) && options.enabled !== false,
    retry: false,
  });
}

/** Say one DM to a seat. The author is the operator: head-api's seat is the operator's own. */
export function usePostLetibotSeatMessage(
  endpoint: string | null | undefined,
  seatId: string | null,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (text: string) =>
      postLetibotSeatMessage(endpoint as string, seatId as string, text),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: letibotSeatMessagesKey(endpoint ?? '', seatId ?? ''),
      });
    },
  });
}

/** A row filed onto a seat's board: the words as filed, and the room line that says so. */
export type LetibotSeatTodoFiled = { seat: string; content: string; line_seq: number | null };

/** A row filed from a room line: `room` and `seq` link the row to the line, both ways. */
export type LetibotSeatTodoFiling = { content: string; room?: string; seq?: number };

export async function postLetibotSeatTodo(
  endpoint: string,
  seatId: string,
  filing: LetibotSeatTodoFiling,
): Promise<LetibotSeatTodoFiled> {
  const body: Record<string, unknown> = { endpoint, content: filing.content };
  if (filing.room != null && filing.seq != null) {
    body.room = filing.room;
    body.seq = filing.seq;
  }
  const response: { seat?: string; content?: string; line_seq?: number | null } =
    await request.post(letibotSeatTodoPostUrl(seatId), body);
  return {
    seat: response?.seat ?? seatId,
    content: response?.content ?? filing.content,
    line_seq: typeof response?.line_seq === 'number' ? response.line_seq : null,
  };
}

/**
 * File one row on a seat's board as the operator. The board, the roster's open rows and the room
 * the line was filed from all move, so all three are read again.
 */
export function useFileLetibotSeatTodo(endpoint: string | null | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ seatId, filing }: { seatId: string; filing: LetibotSeatTodoFiling }) =>
      postLetibotSeatTodo(endpoint as string, seatId, filing),
    onSuccess: (_filed, { seatId, filing }) => {
      queryClient.invalidateQueries({ queryKey: letibotSeatTodosKey(endpoint ?? '', seatId) });
      queryClient.invalidateQueries({ queryKey: letibotSeatsKey(endpoint ?? '') });
      if (filing.room != null) {
        queryClient.invalidateQueries({
          queryKey: ['letibotRoomMessages', endpoint, filing.room],
        });
      }
    },
  });
}

/** Live seats first, then by name: the picker offers the seats that can take a row now on top. */
export function seatsForPicker(seats: LetibotSeat[]): LetibotSeat[] {
  return [...seats]
    .filter((seat) => seat.subagent !== true)
    .sort((a, b) => {
      if (a.live !== b.live) {
        return a.live ? -1 : 1;
      }
      return (a.name || a.id).localeCompare(b.name || b.id);
    });
}

/** After a row's answer or move: the board and the roster's open rows are read again. */
function useBoardRefresh(endpoint: string | null | undefined, seatId: string | null) {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: letibotSeatTodosKey(endpoint ?? '', seatId ?? '') });
    queryClient.invalidateQueries({ queryKey: letibotSeatsKey(endpoint ?? '') });
  };
}

/** Answer the question a row waits on. Only the row's own buttons and reply box call this. */
export function useAnswerLetibotSeatTodo(
  endpoint: string | null | undefined,
  seatId: string | null,
) {
  const refresh = useBoardRefresh(endpoint, seatId);
  return useMutation({
    mutationFn: (answer: LetibotSeatAnswer) =>
      answerLetibotSeatTodo(endpoint as string, seatId as string, answer),
    onSuccess: refresh,
  });
}

/** Move one of the operator's own rows: `completed` marks it done, `pending` opens it again. */
export function useMoveLetibotSeatTodo(endpoint: string | null | undefined, seatId: string | null) {
  const refresh = useBoardRefresh(endpoint, seatId);
  return useMutation({
    mutationFn: (move: LetibotSeatMove) =>
      moveLetibotSeatTodo(endpoint as string, seatId as string, move),
    onSuccess: refresh,
  });
}
