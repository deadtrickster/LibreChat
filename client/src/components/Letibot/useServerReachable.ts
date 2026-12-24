import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { apiBaseUrl } from 'librechat-data-provider';

/** How often a server that went away is asked again, and the least time between two first checks. */
export const DOWN_PROBE_MS = 5_000;
export const PROBE_GAP_MS = 10_000;
const PROBE_TIMEOUT_MS = 5_000;

async function healthy(): Promise<boolean> {
  try {
    const res = await fetch(`${apiBaseUrl()}/health`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Whether this app's own server is away, as during an image swap or a reboot. Nothing is polled
 * while things work: a failed read or write is what asks `/health`, and only a failed `/health`
 * says the server is away. Once it answers again every query is read afresh.
 */
export default function useServerReachable(
  onError?: (queryKey: readonly unknown[] | null) => void,
): boolean {
  const queryClient = useQueryClient();
  const [down, setDown] = useState(false);
  const lastProbe = useRef(0);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const probe = useCallback(async () => {
    const now = Date.now();
    if (now - lastProbe.current < PROBE_GAP_MS) {
      return;
    }
    lastProbe.current = now;
    if (!(await healthy())) {
      setDown(true);
    }
  }, []);

  useEffect(() => {
    const unQueries = queryClient.getQueryCache().subscribe((event) => {
      if (event?.type === 'updated' && event.action?.type === 'error') {
        onErrorRef.current?.(event.query.queryKey);
        void probe();
      }
    });
    const unMutations = queryClient.getMutationCache().subscribe((event) => {
      if (event?.type === 'updated' && event.action?.type === 'error') {
        onErrorRef.current?.(null);
        void probe();
      }
    });
    return () => {
      unQueries();
      unMutations();
    };
  }, [queryClient, probe]);

  useEffect(() => {
    if (!down) {
      return;
    }
    let stopped = false;
    const timer = setInterval(async () => {
      if (!stopped && (await healthy())) {
        stopped = true;
        clearInterval(timer);
        setDown(false);
        void queryClient.invalidateQueries();
      }
    }, DOWN_PROBE_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [down, queryClient]);

  return down;
}
