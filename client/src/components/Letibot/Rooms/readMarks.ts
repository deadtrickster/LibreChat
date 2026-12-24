import { useCallback, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { LetibotRoom } from '~/data-provider/Letibot/rooms';
import {
  fetchLetibotReadMarks,
  letibotRoomsKey,
  postLetibotReadMarks,
} from '~/data-provider/Letibot/rooms';
import type { ReadMarks } from './model';
import { DM_FLOOR, loadMarks, markRead, saveMarks } from './model';

export const letibotReadMarksKey = (endpoint: string) => ['letibotReadMarks', endpoint];

const migratedKey = (endpoint: string) => `letibot-rooms-read-migrated:${endpoint}`;

/** Marks this browser kept before the head kept them, sent once so nothing read turns unread. */
function takeLegacyMarks(endpoint: string): ReadMarks | null {
  try {
    if (localStorage.getItem(migratedKey(endpoint)) != null) {
      return null;
    }
    const marks = loadMarks(endpoint);
    return Object.keys(marks).length > 0 ? marks : null;
  } catch {
    return null;
  }
}

function noteMigrated(endpoint: string): void {
  try {
    localStorage.setItem(migratedKey(endpoint), '1');
  } catch {
    /* A browser that keeps nothing sends its marks again, which moves nothing back. */
  }
}

const forward = (have: ReadMarks, given: ReadMarks): ReadMarks => {
  const next = { ...have };
  for (const [key, seq] of Object.entries(given)) {
    if ((next[key] ?? -1) < seq) {
      next[key] = seq;
    }
  }
  return next;
};

/**
 * The reader's room marks. The head keeps them per account, so the phone and the desktop agree; an
 * older head keeps none and this browser's own marks stand in. `server` says which one is in use.
 */
export default function useReadMarks(endpoint: string) {
  const queryClient = useQueryClient();
  const key = letibotReadMarksKey(endpoint);
  const query = useQuery({
    queryKey: key,
    queryFn: () => fetchLetibotReadMarks(endpoint),
    enabled: endpoint !== '',
    retry: false,
    staleTime: 15_000,
    refetchOnWindowFocus: true,
  });
  const server = query.isSuccess && query.data != null;
  const ready = query.isSuccess || query.isError;
  const marks: ReadMarks = server ? (query.data as ReadMarks) : loadMarks(endpoint);

  /** Move marks forward wherever they are kept, and recount the rooms from them. */
  const ack = useCallback(
    (given: ReadMarks) => {
      const entries = Object.entries(given).filter(([, seq]) => Number.isInteger(seq) && seq >= 0);
      if (endpoint === '' || entries.length === 0) {
        return;
      }
      const clean = Object.fromEntries(entries);
      const current = queryClient.getQueryData<ReadMarks | null>(key);
      if (current === undefined && !queryClient.getQueryState(key)?.error) {
        /* Not read yet: the view acks again once the marks are in. */
        return;
      }
      if (current == null) {
        for (const [k, seq] of entries) {
          markRead(endpoint, k, seq);
        }
        return;
      }
      if (entries.every(([k, seq]) => (current[k] ?? -1) >= seq)) {
        return;
      }
      queryClient.setQueryData<ReadMarks | null>(key, forward(current, clean));
      postLetibotReadMarks(endpoint, clean)
        .then((stored) => {
          if (stored != null) {
            queryClient.setQueryData<ReadMarks | null>(key, (have) => forward(have ?? {}, stored));
          }
          void queryClient.invalidateQueries({ queryKey: letibotRoomsKey(endpoint) });
        })
        .catch(() => {
          /* The next read of the marks says where they stand. */
        });
    },
    [endpoint, key, queryClient],
  );

  useEffect(() => {
    if (!server || endpoint === '') {
      return;
    }
    const legacy = takeLegacyMarks(endpoint);
    if (legacy != null) {
      ack(legacy);
    }
    noteMigrated(endpoint);
  }, [server, endpoint, ack]);

  /** Rooms the reader has no mark for count from where they stand now, not from their first line. */
  const baseline = useCallback(
    (rooms: LetibotRoom[], dmLastSeq: number | null) => {
      const missing: ReadMarks = {};
      for (const room of rooms) {
        if (marks[room.room] == null) {
          missing[room.room] = room.last_seq;
        }
      }
      if (dmLastSeq != null && marks[DM_FLOOR] == null) {
        missing[DM_FLOOR] = dmLastSeq;
      }
      if (Object.keys(missing).length === 0) {
        return;
      }
      if (server) {
        ack(missing);
      } else {
        saveMarks(endpoint, { ...missing, ...loadMarks(endpoint) });
      }
    },
    [marks, server, ack, endpoint],
  );

  return { marks, server, ready, ack, baseline };
}
