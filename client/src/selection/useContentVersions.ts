/**
 * The versions a message keeps of one diagram, read live from the cached thread. An edit by the
 * model or a Restore merges the message's new metadata into the cache, and every card showing
 * that diagram moves to the new version.
 */
import { useCallback, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { QueryKeys, dataService, mermaidVersionsOf, svgVersionsOf } from 'librechat-data-provider';
import type { QueryClient } from '@tanstack/react-query';
import type { ContentVersion, TMessage } from 'librechat-data-provider';

const NONE: ContentVersion[] = [];

/*
 * Version metadata fetched after an edit, kept beside the thread cache: a turn still streaming
 * can write its own older copy of the thread back over the cache.
 */
const fetched = new Map<string, Record<string, unknown>>();
const listeners = new Set<() => void>();
const fetchedKey = (conversationId: string, messageId: string) => `${conversationId}:${messageId}`;

/** Merges a message's version metadata into the cached thread. */
export function mergeContentMetadata(
  queryClient: QueryClient,
  conversationId: string,
  messageId: string,
  metadata: Record<string, unknown>,
) {
  const key = fetchedKey(conversationId, messageId);
  fetched.set(key, { ...(fetched.get(key) ?? {}), ...metadata });
  listeners.forEach((listener) => listener());
  queryClient.setQueryData<TMessage[]>([QueryKeys.messages, conversationId], (prev) => {
    if (!prev) {
      return prev;
    }
    const index = prev.findIndex((message) => message.messageId === messageId);
    if (index < 0) {
      return prev;
    }
    const next = [...prev];
    const defined = Object.fromEntries(
      Object.entries(metadata).filter(([, value]) => value !== undefined),
    );
    next[index] = { ...next[index], metadata: { ...(next[index].metadata ?? {}), ...defined } };
    return next;
  });
}

/** Reloads one message's versions from the server into the cache. */
export async function reloadContentVersions(
  queryClient: QueryClient,
  conversationId: string,
  messageId: string,
) {
  const content = await dataService.getSelectionContent(conversationId, messageId);
  mergeContentMetadata(queryClient, conversationId, messageId, content.metadata ?? {});
}

export function useMermaidVersions(
  conversationId: string | null | undefined,
  messageId: string | null | undefined,
  part: number,
  block: number,
  versionsOf: typeof mermaidVersionsOf = mermaidVersionsOf,
): ContentVersion[] {
  const queryClient = useQueryClient();
  const read = useCallback(() => {
    if (!conversationId || !messageId) {
      return NONE;
    }
    const messages = queryClient.getQueryData<TMessage[]>([QueryKeys.messages, conversationId]);
    const message = messages?.find((one) => one.messageId === messageId);
    const cached = versionsOf(message?.metadata, part, block);
    const kept = versionsOf(fetched.get(fetchedKey(conversationId, messageId)), part, block);
    const versions = kept.length > cached.length ? kept : cached;
    return versions.length > 0 ? versions : NONE;
  }, [queryClient, conversationId, messageId, part, block, versionsOf]);
  const subscribe = useCallback(
    (notify: () => void) => {
      listeners.add(notify);
      const unsubscribe = queryClient.getQueryCache().subscribe(notify);
      return () => {
        listeners.delete(notify);
        unsubscribe();
      };
    },
    [queryClient],
  );
  return useSyncExternalStore(subscribe, read, read);
}

/** The same for an svg fence. */
export function useSvgVersions(
  conversationId: string | null | undefined,
  messageId: string | null | undefined,
  part: number,
  block: number,
): ContentVersion[] {
  return useMermaidVersions(conversationId, messageId, part, block, svgVersionsOf);
}
