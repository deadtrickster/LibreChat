import { createContext, useContext, useMemo } from 'react';
import type { ReactNode } from 'react';
import { useSharedConversationsQuery } from 'librechat-data-provider/react-query';
import { useSocialEnabled } from '~/data-provider/Social';

type SocialState = { enabled: boolean; sharedIds: ReadonlySet<string> };

const SocialContext = createContext<SocialState>({ enabled: false, sharedIds: new Set() });

/** One shared-list read for the app, so sidebar rows look up their marker without a query each. */
export function SocialProvider({ children }: { children: ReactNode }) {
  const enabled = useSocialEnabled();
  const { data } = useSharedConversationsQuery({ enabled });
  const value = useMemo(
    () => ({ enabled, sharedIds: new Set((data ?? []).map((c) => c.conversationId)) }),
    [enabled, data],
  );
  return <SocialContext.Provider value={value}>{children}</SocialContext.Provider>;
}

export const useSocial = () => useContext(SocialContext);
