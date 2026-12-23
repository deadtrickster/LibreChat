/**
 * The client mirror of the server's selection, and whether the person attached it to the next
 * message. Writes are serialised per conversation and applied optimistically; the server's
 * answer (with its rev) replaces the mirror.
 */
import { useCallback, useMemo } from 'react';
import { atom, useAtom } from 'jotai';
import { atomFamily } from 'jotai/utils';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  EMPTY_SELECTION,
  QueryKeys,
  containerKey,
  dataService,
  refKey,
} from 'librechat-data-provider';
import type { SelectionEntry, TSelection } from 'librechat-data-provider';

/** "Add selection to prompt": the live selection rides with the next message. */
export const selectionAttachedFamily = atomFamily((_conversationId: string) => atom(false));

const chains = new Map<string, Promise<unknown>>();

export const selectionKey = (conversationId: string) => [QueryKeys.selection, conversationId];

export const isRouted = (conversationId?: string | null): conversationId is string =>
  !!conversationId && conversationId !== 'new';

export function useSelection(conversationId?: string | null) {
  const queryClient = useQueryClient();
  const routed = isRouted(conversationId);
  const key = selectionKey(conversationId ?? '');
  const { data } = useQuery<TSelection>(key, () => dataService.getSelection(conversationId!), {
    enabled: routed,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });
  const entries = useMemo(() => data?.entries ?? [], [data]);
  const [attached, setAttached] = useAtom(selectionAttachedFamily(conversationId ?? ''));

  const write = useCallback(
    (next: SelectionEntry[]) => {
      if (!routed) {
        return;
      }
      /* A first read still in flight would land after this write and undo it. */
      queryClient.cancelQueries(key, undefined, { revert: false });
      const previous = queryClient.getQueryData<TSelection>(key) ?? EMPTY_SELECTION;
      queryClient.setQueryData<TSelection>(key, { ...previous, entries: next });
      if (!next.some((entry) => !entry.stale)) {
        setAttached(false);
      }
      const run = (chains.get(conversationId) ?? Promise.resolve())
        .catch(() => undefined)
        .then(() =>
          next.length === 0
            ? dataService.clearSelection(conversationId)
            : dataService.putSelection(conversationId, next),
        )
        .then((saved) => {
          const current = queryClient.getQueryData<TSelection>(key);
          /* Only the newest write's answer is the truth; an older one would undo a later click. */
          if (current?.entries === next) {
            queryClient.setQueryData(key, saved);
          }
        })
        .catch(() => queryClient.invalidateQueries(key));
      chains.set(conversationId, run);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [conversationId, routed, queryClient, setAttached],
  );

  const current = useCallback(
    () => queryClient.getQueryData<TSelection>(key)?.entries ?? [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [conversationId, queryClient],
  );

  /** Replaces one piece of content's entries, keeping every other piece's. */
  const replaceIn = useCallback(
    (type: string, container: SelectionEntry['ref']['container'], next: SelectionEntry[]) => {
      const group = containerKey(type, container);
      const others = current().filter(
        (entry) => containerKey(entry.ref.type, entry.ref.container) !== group,
      );
      write([...others, ...next]);
    },
    [current, write],
  );

  const toggle = useCallback(
    (entry: SelectionEntry) => {
      const list = current();
      const id = refKey(entry.ref);
      const without = list.filter((one) => refKey(one.ref) !== id);
      write(without.length === list.length ? [...list, entry] : without);
    },
    [current, write],
  );

  const clearIn = useCallback(
    (type: string, container: SelectionEntry['ref']['container']) => replaceIn(type, container, []),
    [replaceIn],
  );

  const clearGroup = useCallback(
    (group: string) =>
      write(
        current().filter((entry) => containerKey(entry.ref.type, entry.ref.container) !== group),
      ),
    [current, write],
  );

  const clear = useCallback(() => write([]), [write]);

  const live = useMemo(() => entries.filter((entry) => !entry.stale), [entries]);

  return {
    entries,
    live,
    rev: data?.rev ?? 0,
    attached: attached && live.length > 0,
    setAttached,
    write,
    current,
    replaceIn,
    toggle,
    clearIn,
    clearGroup,
    clear,
  };
}

export type SelectionApi = ReturnType<typeof useSelection>;
