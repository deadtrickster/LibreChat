import { createContext, useContext, useEffect, useMemo, useReducer } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { QueryKeys } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import { useSharedConversationsQuery } from 'librechat-data-provider/react-query';
import { useSocialEnabled } from '~/data-provider/Social';

type SocialState = { enabled: boolean; sharedIds: ReadonlySet<string> };

const SocialContext = createContext<SocialState>({ enabled: false, sharedIds: new Set() });

/** Nothing above this provider re-renders, so its own query updates are followed from the cache. */
const SOCIAL_KEYS = new Set<string>([QueryKeys.socialEnabled, QueryKeys.socialSharedConversations]);

function useSocialCacheTick(): void {
  const queryClient = useQueryClient();
  const [, bump] = useReducer((count: number) => count + 1, 0);
  useEffect(
    () =>
      queryClient.getQueryCache().subscribe((event) => {
        if (event.type === 'updated' && SOCIAL_KEYS.has(String(event.query.queryKey[0]))) {
          bump();
        }
      }),
    [queryClient],
  );
}

/** One shared-list read for the app, so sidebar rows look up their marker without a query each. */
export function SocialProvider({ children }: { children: ReactNode }) {
  useSocialCacheTick();
  const enabled = useSocialEnabled();
  const { data } = useSharedConversationsQuery({ enabled });
  const value = useMemo(
    () => ({ enabled, sharedIds: new Set((data ?? []).map((c) => c.conversationId)) }),
    [enabled, data],
  );
  return <SocialContext.Provider value={value}>{children}</SocialContext.Provider>;
}

export const useSocial = () => useContext(SocialContext);
