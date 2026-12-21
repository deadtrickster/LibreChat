import { useEffect, useRef } from 'react';
import { SSE } from 'sse.js';
import { useQueryClient } from '@tanstack/react-query';
import { QueryKeys, request } from 'librechat-data-provider';
import { useAuthContext } from '~/hooks/AuthContext';
import { letibotEventsUrl } from '~/data-provider/Letibot/cards';

const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 30_000;

/**
 * Follows the user's card events: the notify push tells the browser a card opened or settled in
 * any of the user's letibot conversations, so the dock, the sidebar badge, the tab title and the
 * island refetch. `refetchOnWindowFocus` and the queries' own interval cover a missed push.
 */
export default function useLetibotCardEvents(enabled: boolean) {
  const queryClient = useQueryClient();
  const { token } = useAuthContext();
  const tokenRef = useRef(token);
  tokenRef.current = token;

  useEffect(() => {
    if (!enabled || !tokenRef.current) {
      return;
    }
    let source: SSE | null = null;
    let stopped = false;
    let retryMs = RETRY_MIN_MS;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    const refetch = () => {
      void queryClient.invalidateQueries([QueryKeys.letibotCards]);
      void queryClient.invalidateQueries([QueryKeys.letibotOpenCards]);
    };

    const connect = () => {
      if (stopped) {
        return;
      }
      source = new SSE(letibotEventsUrl(), {
        method: 'GET',
        headers: { Authorization: `Bearer ${tokenRef.current}` },
      });
      source.addEventListener('cards', () => {
        retryMs = RETRY_MIN_MS;
        refetch();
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
      source?.close();
    };
  }, [enabled, queryClient]);
}
