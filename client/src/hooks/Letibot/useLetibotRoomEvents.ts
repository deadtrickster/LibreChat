import { useEffect, useRef } from 'react';
import { SSE } from 'sse.js';
import { request } from 'librechat-data-provider';
import { useAuthContext } from '~/hooks/AuthContext';
import { letibotRoomEventsUrl, parseRoomMark } from '~/data-provider/Letibot/rooms';
import type { LetibotRoomMark } from '~/data-provider/Letibot/rooms';

/** One pushed event: a line (`message`) or a pin or reaction that moved (`mark`), as head-api sent it. */
export type LetibotRoomEvent = { event: 'message' | 'mark'; data: Record<string, unknown> | null };

/** The frame's JSON, or null for one that does not parse: that one costs a refetch, not the stream. */
export function roomEventOf(event: 'message' | 'mark', raw: unknown): LetibotRoomEvent {
  try {
    const data: unknown = typeof raw === 'string' ? JSON.parse(raw) : null;
    return {
      event,
      data: typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : null,
    };
  } catch {
    return { event, data: null };
  }
}

const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 30_000;
/** Lines arrive in bursts; they are handed on together, once per burst. */
const COALESCE_MS = 500;

/**
 * Follows the box's rooms while `enabled`, and calls `onEvent` once per burst with the events of
 * that burst, oldest first. `onMark` takes each readable pin or reaction change at once, in place.
 *
 * The caller is the Rooms panel, and that is the whole point: the coordinator marks what it pushes
 * to a seat as seen, so a follower that ran all the time would mark lines the operator never looked
 * at — in the TUI, in the notifier, everywhere the seat shares its seen set. Opening the panel is
 * the operator saying "I am looking"; closing it leaves the lines unmarked, exactly as they are
 * when nobody has the TUI's room pane open. The unread counts come from the plain reads, which
 * move nothing at all.
 */
export default function useLetibotRoomEvents(
  endpoint: string,
  enabled: boolean,
  onEvent: (events: LetibotRoomEvent[]) => void,
  onMark?: (mark: LetibotRoomMark) => void,
) {
  const { token } = useAuthContext();
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const eventRef = useRef(onEvent);
  eventRef.current = onEvent;
  const markRef = useRef(onMark);
  markRef.current = onMark;

  useEffect(() => {
    if (!enabled || endpoint === '' || !tokenRef.current) {
      return;
    }
    let source: SSE | null = null;
    let stopped = false;
    let retryMs = RETRY_MIN_MS;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let coalesceTimer: ReturnType<typeof setTimeout> | undefined;

    let pending: LetibotRoomEvent[] = [];
    const fire = () => {
      coalesceTimer = undefined;
      const events = pending;
      pending = [];
      eventRef.current(events);
    };

    const connect = () => {
      if (stopped) {
        return;
      }
      source = new SSE(letibotRoomEventsUrl(endpoint), {
        method: 'GET',
        headers: { Authorization: `Bearer ${tokenRef.current}` },
      });
      const burst = (kind: 'message' | 'mark') => (e: MessageEvent) => {
        retryMs = RETRY_MIN_MS;
        pending.push(roomEventOf(kind, e?.data));
        if (coalesceTimer == null) {
          coalesceTimer = setTimeout(fire, COALESCE_MS);
        }
      };
      source.addEventListener('message', burst('message'));
      /* A pin or a reaction changed on a line. */
      const markBurst = burst('mark');
      source.addEventListener('mark', (e: MessageEvent) => {
        const mark = parseRoomMark(e.data);
        if (mark == null || markRef.current == null) {
          markBurst(e);
          return;
        }
        retryMs = RETRY_MIN_MS;
        markRef.current(mark);
      });
      source.addEventListener('error', async (e: MessageEvent & { responseCode?: number }) => {
        source?.close();
        if (stopped || e.responseCode === 404) {
          return;
        }
        if (e.responseCode === 401) {
          try {
            const refreshed = await request.refreshToken();
            if (refreshed?.token) {
              tokenRef.current = refreshed.token;
            }
          } catch {
            /* the retry below fails the same way and backs off */
          }
        }
        retryTimer = setTimeout(connect, retryMs);
        retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
      });
      source.stream();
    };

    connect();
    return () => {
      stopped = true;
      clearTimeout(retryTimer);
      clearTimeout(coalesceTimer);
      source?.close();
    };
  }, [enabled, endpoint]);
}
