import { useEffect, useRef, useState } from 'react';
import { SSE } from 'sse.js';
import { request } from 'librechat-data-provider';
import { useAuthContext } from '~/hooks/AuthContext';
import { letibotSeatEventsUrl } from '~/data-provider/Letibot/seats';
import type { LetibotSeatMessage, LetibotSeatTodo } from '~/data-provider/Letibot/seats';

const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 30_000;

/** What the seats stream carries: one DM line, or a board that moved (its open rows). */
export type LetibotSeatEvent =
  | { type: 'message'; row: LetibotSeatMessage }
  | { type: 'board'; seat: string; rows: LetibotSeatTodo[] };

function parseEvent(name: string, data: unknown): LetibotSeatEvent | null {
  if (typeof data !== 'string' || data === '') {
    return null;
  }
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }
  if (value == null || typeof value !== 'object') {
    return null;
  }
  if (name === 'board') {
    const event = value as { seat?: unknown; rows?: unknown };
    if (typeof event.seat !== 'string' || event.seat === '') {
      return null;
    }
    return {
      type: 'board',
      seat: event.seat,
      rows: Array.isArray(event.rows) ? (event.rows as LetibotSeatTodo[]) : [],
    };
  }
  const row = value as { seq?: unknown };
  if (typeof row.seq !== 'number') {
    return null;
  }
  return { type: 'message', row: value as LetibotSeatMessage };
}

/**
 * Follows the seats stream while `enabled`, calling `onEvent` for each DM and each board that moved.
 * The caller is the Boards panel: opening it is the operator saying "I am looking", and closing it
 * stops the stream rather than leaving a follower running all the time.
 */
export default function useLetibotSeatEvents(
  endpoint: string,
  enabled: boolean,
  onEvent: (event: LetibotSeatEvent) => void,
) {
  const { token } = useAuthContext();
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const eventRef = useRef(onEvent);
  eventRef.current = onEvent;
  const [live, setLive] = useState(false);

  useEffect(() => {
    if (!enabled || endpoint === '' || !tokenRef.current) {
      return;
    }
    let source: SSE | null = null;
    let stopped = false;
    let retryMs = RETRY_MIN_MS;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    const connect = () => {
      if (stopped) {
        return;
      }
      source = new SSE(letibotSeatEventsUrl(endpoint), {
        method: 'GET',
        headers: { Authorization: `Bearer ${tokenRef.current}` },
      });
      const deliver = (name: string) => (e: MessageEvent) => {
        retryMs = RETRY_MIN_MS;
        const event = parseEvent(name, e.data);
        if (event != null) {
          eventRef.current(event);
        }
      };
      source.addEventListener('open', () => setLive(true));
      source.addEventListener('message', deliver('message'));
      source.addEventListener('board', deliver('board'));
      source.addEventListener('error', async (e: MessageEvent & { responseCode?: number }) => {
        source?.close();
        setLive(false);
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
      source?.close();
      setLive(false);
    };
  }, [enabled, endpoint]);
  return live;
}
