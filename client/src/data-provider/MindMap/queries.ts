import { useQuery } from '@tanstack/react-query';
import { apiBaseUrl, request } from 'librechat-data-provider';
import type { QueryObserverResult } from '@tanstack/react-query';

export type MindMapKind = 'day' | 'week';

export type MindMapNode = {
  id: string;
  type: 'period' | 'topic' | 'conversation';
  label: string;
  summary?: string;
  keyPoints?: string[];
  conversationId?: string;
  conversationIds?: string[];
  turnCount?: number;
  importance?: number;
  weight?: number;
};

export type MindMapEdge = {
  source: string;
  target: string;
  type: 'covers' | 'mentions' | 'related';
  weight: number;
  primary?: boolean;
};

export type MindMapGraph = {
  period: { kind: MindMapKind; id: string; start: string; end: string; days?: string[] };
  status: 'ready' | 'building' | 'empty' | 'error';
  builtAt: string | null;
  days: { date: string; conversations: number }[];
  nodes: MindMapNode[];
  edges: MindMapEdge[];
};

export const useMindMapEnabledQuery = (enabled = true): QueryObserverResult<{ enabled: boolean }> =>
  useQuery<{ enabled: boolean }>(
    ['mindmapEnabled'],
    () => request.get(`${apiBaseUrl()}/api/mindmap/enabled`),
    { enabled, retry: false, staleTime: 5 * 60_000, refetchOnWindowFocus: false },
  );

/** Polls while the server is still building the period. */
export const useMindMapQuery = (
  kind: MindMapKind,
  date: string,
): QueryObserverResult<MindMapGraph> =>
  useQuery<MindMapGraph>(
    ['mindmap', kind, date],
    () => request.get(`${apiBaseUrl()}/api/mindmap/${kind}/${date}`),
    {
      keepPreviousData: true,
      refetchOnWindowFocus: false,
      refetchInterval: (data) => (data?.status === 'building' ? 2500 : false),
    },
  );
