import { useEffect, useRef } from 'react';
import { SSE } from 'sse.js';
import { request } from 'librechat-data-provider';
import { useAuthContext } from '~/hooks/AuthContext';
import { letibotRoomEventsUrl, parseRoomMark } from '~/data-provider/Letibot/rooms';
import type { LetibotRoomMark } from '~/data-provider/Letibot/rooms';

const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 30_000;
/** Lines arrive in bursts; one refetch per burst is enough for a list this short. */
const COALESCE_MS = 500;

/**
 * Follows the box's rooms while `enabled`, and calls `onEvent` once per burst of room lines and
 * `onMark` for each pin or reaction change, which the caller applies in place without a reread.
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
  onEvent: () => void,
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

    const fire = () => {
      coalesceTimer = undefined;
      eventRef.current();
    };

    const connect = () => {
      if (stopped) {
        return;
      }
      source = new SSE(letibotRoomEventsUrl(endpoint), {
        method: 'GET',
        headers: { Authorization: `Bearer ${tokenRef.current}` },
      });
      const burst = () => {
        retryMs = RETRY_MIN_MS;
        if (coalesceTimer == null) {
          coalesceTimer = setTimeout(fire, COALESCE_MS);
        }
      };
      source.addEventListener('message', burst);
      /* A mark carries the line's whole state; only one that cannot be read falls back to a reread. */
      source.addEventListener('mark', (e: MessageEvent) => {
        const mark = parseRoomMark(e.data);
        if (mark == null || markRef.current == null) {
          burst();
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
