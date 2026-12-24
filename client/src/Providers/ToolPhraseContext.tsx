import { useMemo } from 'react';
import type { ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ToolPhraseLoaderContext } from '@librechat/chat/react';
import type { ToolPhraseLoader } from '@librechat/chat/react';
import { fetchLetibotPhrase, letibotPhraseKey } from '~/data-provider/Letibot/phrase';

/**
 * Lets a tool row no phrase template covers ask the small model for a sentence. Each shape is
 * asked once per page and kept; a refusal or a disabled model leaves the row's fallback.
 */
export function ToolPhraseProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const loader = useMemo<ToolPhraseLoader>(
    () => (ask) =>
      queryClient
        .fetchQuery(letibotPhraseKey(ask), () => fetchLetibotPhrase(ask), {
          staleTime: Infinity,
          cacheTime: Infinity,
          retry: false,
        })
        .catch(() => null),
    [queryClient],
  );
  return (
    <ToolPhraseLoaderContext.Provider value={loader}>{children}</ToolPhraseLoaderContext.Provider>
  );
}
