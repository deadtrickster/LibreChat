import { createContext, useContext } from 'react';
import { useQuery } from '@tanstack/react-query';
import { LETIBOT_ENDPOINT, normalizeEndpointName } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import { fetchLetibotSessions, letibotSessionsKey } from '~/data-provider/Letibot/sessions';
import type { LetibotSessionsResponse } from '~/data-provider/Letibot/sessions';

/** Card headers re-read the shared session list at most this often, however many cards mount. */
const WORKSPACE_STALE_MS = 5 * 60_000;

export const DiffWorkspaceContext = createContext<string | undefined>(undefined);

/** The worktree a chat's diff card paths are shown relative to; undefined shows them whole. */
export const useDiffWorkspace = (): string | undefined => useContext(DiffWorkspaceContext);

function SessionWorkspace({
  endpoint,
  model,
  children,
}: {
  endpoint: string;
  model: string;
  children: ReactNode;
}) {
  const { data } = useQuery<LetibotSessionsResponse>(
    letibotSessionsKey(endpoint),
    () => fetchLetibotSessions(endpoint),
    { staleTime: WORKSPACE_STALE_MS, refetchOnWindowFocus: false, retry: false },
  );
  const workspace = data?.sessions?.find((session) => session.model_id === model)?.workspace;
  return (
    <DiffWorkspaceContext.Provider value={workspace || undefined}>
      {children}
    </DiffWorkspaceContext.Provider>
  );
}

/**
 * Provides the worktree of the letibot session a chat talks to, as head-api lists it. Any other
 * chat, or a list that has not answered, provides nothing and asks nothing.
 */
export function DiffWorkspaceProvider({
  endpoint,
  model,
  children,
}: {
  endpoint?: string | null;
  model?: string | null;
  children: ReactNode;
}) {
  if (!endpoint || !model || normalizeEndpointName(endpoint) !== LETIBOT_ENDPOINT) {
    return <>{children}</>;
  }
  return (
    <SessionWorkspace endpoint={endpoint} model={model}>
      {children}
    </SessionWorkspace>
  );
}
