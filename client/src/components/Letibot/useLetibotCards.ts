/**
 * A letibot session's waiting cards, read from head-api and normalized into the shared dock's
 * cards. The one place a remote chat's cards enter the dock (until the mapper's parts replace it).
 */
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { QueryKeys, boardRowMarker, cardFromLetibotHeadCard } from 'librechat-data-provider';
import { letibotCardsKey, useLetibotCardsQuery } from '~/data-provider/Letibot/cards';
import type { DockCard } from '~/components/Chat/Messages/Content/Card/model';

export function useLetibotCards({
  endpoint,
  model,
  active,
  generationActive,
}: {
  endpoint?: string | null;
  model?: string | null;
  active: boolean;
  generationActive: boolean;
}): {
  cards: DockCard[];
  loading: boolean;
  freshAt: number;
  refresh: () => void;
} {
  const queryClient = useQueryClient();
  const { data, isLoading, dataUpdatedAt } = useLetibotCardsQuery(
    endpoint ?? '',
    model ?? '',
    active,
  );
  const wasGenerating = useRef(false);

  /* A card the session raises inside a turn arrives as a fence in the stream, not as a notify
   * push: the turn ending is what tells the dock to look again. */
  useEffect(() => {
    if (wasGenerating.current && !generationActive && active && endpoint && model) {
      void queryClient.invalidateQueries(letibotCardsKey(endpoint, model));
      void queryClient.invalidateQueries([QueryKeys.letibotOpenCards]);
    }
    wasGenerating.current = generationActive;
  }, [generationActive, active, endpoint, model, queryClient]);

  const refresh = useCallback(() => {
    if (active && endpoint && model) {
      void queryClient.invalidateQueries(letibotCardsKey(endpoint, model));
    }
  }, [active, endpoint, model, queryClient]);

  const cards = useMemo<DockCard[]>(() => {
    if (!active || !endpoint || !model) {
      return [];
    }
    return (data?.cards ?? []).map((head) => {
      const marker = boardRowMarker(head);
      return {
        card: cardFromLetibotHeadCard(head),
        ref: { source: 'letibot', reqId: head.req_id, endpoint, model },
        ...(marker ? { marker } : {}),
      };
    });
  }, [active, data, endpoint, model]);

  return { cards, loading: isLoading, freshAt: dataUpdatedAt, refresh };
}
