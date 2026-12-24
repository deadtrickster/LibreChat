import type {
  LetibotReaction,
  LetibotRoomMessage,
  LetibotRoomMessagesResponse,
} from '~/data-provider/Letibot/rooms';
import type { LetibotRoomEvent } from '~/hooks/Letibot/useLetibotRoomEvents';

/** A pin or a reaction that moved on one line. */
export type RoomMark = {
  room: string;
  seq: number;
  pinned: { by: string; ms: number } | null;
  reactions: LetibotReaction[];
};

/** What one burst of pushed events asks of the rooms already read. */
export type RoomEventPlan = {
  /** An event that names no room, or did not parse: an older head's, so everything is read again. */
  refetch: boolean;
  lines: (LetibotRoomMessage & { room: string })[];
  marks: RoomMark[];
};

const isWhole = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0;

/** Sort a burst into lines to file and marks to apply, or say it has to be read again. */
export function planRoomEvents(events: LetibotRoomEvent[] | undefined): RoomEventPlan {
  const plan: RoomEventPlan = { refetch: false, lines: [], marks: [] };
  if (events == null || events.length === 0) {
    return { ...plan, refetch: true };
  }
  for (const { event, data } of events) {
    const room = data?.room;
    if (data == null || typeof room !== 'string' || room === '' || !isWhole(data.seq)) {
      return { refetch: true, lines: [], marks: [] };
    }
    if (event === 'mark') {
      plan.marks.push({
        room,
        seq: data.seq,
        pinned: (data.pinned as RoomMark['pinned']) ?? null,
        reactions: Array.isArray(data.reactions) ? (data.reactions as LetibotReaction[]) : [],
      });
    } else {
      plan.lines.push(data as unknown as LetibotRoomMessage & { room: string });
    }
  }
  return plan;
}

/**
 * A room window with pushed lines filed in: a line it holds is kept as read, a new one goes in seq
 * order, the window keeps its newest `size`, and `last_seq` never goes back. A thread window takes
 * only its root and its replies.
 */
export function withPushedLines(
  data: LetibotRoomMessagesResponse,
  thread: number | null,
  size: number,
  lines: LetibotRoomMessage[],
): LetibotRoomMessagesResponse {
  const fits = lines.filter((l) => thread == null || l.seq === thread || l.thread === thread);
  const have = new Set(data.messages.map((m) => m.seq));
  const added = fits.filter((l) => !have.has(l.seq));
  if (added.length === 0) {
    return data;
  }
  const merged = [...data.messages, ...added].sort((a, b) => a.seq - b.seq);
  const kept = size > 0 && merged.length > size ? merged.slice(merged.length - size) : merged;
  const newest = added.reduce((max, l) => Math.max(max, l.seq), data.last_seq);
  return { messages: kept, last_seq: newest };
}

/** A room window with one line's pin and reactions replaced by what the mark says. */
export function withMark(
  data: LetibotRoomMessagesResponse,
  mark: RoomMark,
): LetibotRoomMessagesResponse {
  if (!data.messages.some((m) => m.seq === mark.seq)) {
    return data;
  }
  return {
    ...data,
    messages: data.messages.map((m) => {
      if (m.seq !== mark.seq) {
        return m;
      }
      const next: LetibotRoomMessage = { ...m, reactions: mark.reactions };
      if (mark.pinned != null) {
        next.pinned = mark.pinned;
      } else {
        delete next.pinned;
      }
      return next;
    }),
  };
}
