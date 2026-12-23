import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { QueryKeys, apiBaseUrl, request } from 'librechat-data-provider';
import type {
  LetibotChildTranscriptResponse,
  LetibotChildrenResponse,
} from 'librechat-data-provider';
import { verbRefusal } from './verbs';
import type { LetibotVerbRefusal } from './verbs';

/**
 * The fork's subagent routes for a letibot chat: the session's children and one child's
 * transcript, paged towards the top with the `before` cursor. Both carry the user's own stored key
 * server-side, and both are read-only: a chat never prompts a subagent.
 */
const query = (endpoint: string, model: string) =>
  `endpoint=${encodeURIComponent(endpoint)}&model=${encodeURIComponent(model)}`;

export const letibotChildrenUrl = (endpoint: string, model: string): string =>
  `${apiBaseUrl()}/api/letibot/children?${query(endpoint, model)}`;

export const letibotChildTranscriptUrl = (
  endpoint: string,
  model: string,
  child: string,
  page?: { limit?: number; before?: number | null },
): string => {
  const params = new URLSearchParams(query(endpoint, model));
  if (page?.limit != null) {
    params.set('limit', String(page.limit));
  }
  if (page?.before != null) {
    params.set('before', String(page.before));
  }
  return `${apiBaseUrl()}/api/letibot/children/${encodeURIComponent(child)}/transcript?${params}`;
};

export const letibotChildrenKey = (endpoint: string, model: string) => [
  QueryKeys.letibotChildren,
  endpoint,
  model,
];

export const letibotChildTranscriptKey = (
  endpoint: string,
  model: string,
  child: string,
  limit: number,
) => [QueryKeys.letibotChildTranscript, endpoint, model, child, limit];

export const fetchLetibotChildren = (
  endpoint: string,
  model: string,
): Promise<LetibotChildrenResponse> => request.get(letibotChildrenUrl(endpoint, model));

/** Rows per transcript page: the drawer is narrow, and head-api's default of 50 is a long scroll. */
export const CHILD_TRANSCRIPT_PAGE = 30;

export const fetchLetibotChildTranscript = (
  endpoint: string,
  model: string,
  child: string,
  page: { limit?: number; before?: number | null },
): Promise<LetibotChildTranscriptResponse> =>
  request.get(letibotChildTranscriptUrl(endpoint, model, child, page));

/** The route's `{ error: { code, message } }`, read out of whatever axios threw. */
export const childRefusal = verbRefusal;

export type LetibotChildRefusal = LetibotVerbRefusal;

const enabledFor = (endpoint: string, model: string, enabled: boolean) => ({
  enabled: enabled && endpoint !== '' && model !== '',
  retry: false,
});

/** The subagents a session is running or has run. Read while the drawer's tab is on screen. */
export const useLetibotChildrenQuery = (endpoint: string, model: string, enabled = true) =>
  useQuery<LetibotChildrenResponse>(
    letibotChildrenKey(endpoint, model),
    () => fetchLetibotChildren(endpoint, model),
    {
      ...enabledFor(endpoint, model, enabled),
      refetchInterval: 15_000,
      refetchIntervalInBackground: false,
      staleTime: 0,
    },
  );

/**
 * One child's transcript, oldest page last, "load older" walking the `next_before` cursor up to
 * the top. The pages are joined in the order they were read; the cursor lives in the last page.
 */
export const useLetibotChildTranscriptQuery = (
  endpoint: string,
  model: string,
  child: string | null,
  enabled = true,
) =>
  useInfiniteQuery<LetibotChildTranscriptResponse>(
    letibotChildTranscriptKey(endpoint, model, child ?? '', CHILD_TRANSCRIPT_PAGE),
    ({ pageParam }) =>
      fetchLetibotChildTranscript(endpoint, model, child ?? '', {
        limit: CHILD_TRANSCRIPT_PAGE,
        before: pageParam ?? null,
      }),
    {
      ...enabledFor(endpoint, model, enabled && child != null && child !== ''),
      getNextPageParam: (last) => last.next_before ?? undefined,
      staleTime: 0,
    },
  );

/** Every row of the pages read so far, in transcript order; a page repeats nothing it already had. */
export const transcriptRows = (
  pages: LetibotChildTranscriptResponse[] | undefined,
): NonNullable<LetibotChildTranscriptResponse['rows']> => {
  const seen = new Set<number>();
  const rows: NonNullable<LetibotChildTranscriptResponse['rows']> = [];
  for (const page of pages ?? []) {
    for (const row of page.rows) {
      if (!seen.has(row.i)) {
        seen.add(row.i);
        rows.push(row);
      }
    }
  }
  return rows.sort((a, b) => a.i - b.i);
};
