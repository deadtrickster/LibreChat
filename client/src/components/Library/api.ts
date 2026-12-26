import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { apiBaseUrl, request } from 'librechat-data-provider';
import type { QueryObserverResult } from '@tanstack/react-query';
import type { Verdict } from './remarkLibrary';

export type LibraryPage = {
  cite_id: string;
  kind: 'pdf' | 'passage' | 'chunk';
  title?: string;
  author?: string;
  section?: string;
  url?: string | null;
  book_id?: string | null;
  page?: number | null;
  pages?: number | null;
  text: string;
  highlights: [number, number][];
  terms: [number, number][];
  boxes: [number, number, number, number][];
  aspect?: number;
  image_url?: string;
};

export type FactPassage = {
  n: number;
  cite_id: string;
  title?: string;
  page?: number | null;
  text: string;
};

export type FactCheck = {
  verdict: Verdict;
  reason: string;
  claim: string;
  checked: boolean;
  evidence: { n: number; cite_id: string; title?: string; page?: number | null; quote: string }[];
  passages: FactPassage[];
};

export type ShareJob = {
  job: string;
  status: string;
  summary: string;
  title?: string;
  url?: string;
  filename?: string;
  chunks?: number;
  error?: string;
  duplicate?: boolean;
  proof?: { found: boolean; rank?: number; cite_id?: string };
};

const base = () => `${apiBaseUrl()}/api/library`;

/** `share` false: this account's role may read the library but not share into it. */
export type LibraryStatus = { enabled: boolean; share?: boolean };

export const useLibraryEnabledQuery = (enabled = true): QueryObserverResult<LibraryStatus> =>
  useQuery<LibraryStatus>(['libraryEnabled'], () => request.get(`${base()}/status`), {
    enabled,
    retry: false,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  });

export const useLibraryPageQuery = (cite: string | null, q?: string) =>
  useQuery<LibraryPage>(
    ['libraryPage', cite, q ?? ''],
    () => request.post(`${base()}/page`, { cite, q }) as Promise<LibraryPage>,
    { enabled: !!cite, retry: false, staleTime: 10 * 60_000, refetchOnWindowFocus: false },
  );

/** The page image through the fork's route: the browser holds no library token. */
export const useLibraryPageImage = (url: string | undefined) =>
  useQuery<string>(
    ['libraryPageImage', url],
    async () => {
      const res = await request.getResponse(`${apiBaseUrl()}${url}`, { responseType: 'blob' });
      return URL.createObjectURL(res.data as Blob);
    },
    { enabled: !!url, retry: false, staleTime: Infinity, refetchOnWindowFocus: false },
  );

export const factCheck = (claim: string) =>
  request.post(`${base()}/factcheck`, { claim }) as Promise<FactCheck>;

export const shareUrl = (url: string, clientId: string) =>
  request.post(`${base()}/ingest`, { url, client_id: clientId }) as Promise<ShareJob>;

export const shareFile = async (file: Blob, filename: string, clientId: string) => {
  const q = new URLSearchParams({ filename, client_id: clientId });
  const res = await request.authenticatedFetch(`${base()}/ingest/file?${q}`, {
    method: 'POST',
    headers: { 'Content-Type': file.type || 'application/octet-stream' },
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error(data?.error ?? `HTTP ${res.status}`), { status: res.status });
  }
  return data as ShareJob;
};

export const shareJob = (job: string) => request.get(`${base()}/job/${job}`) as Promise<ShareJob>;

export type LibraryBase = { base: string; description: string; chunks: number; langs: string[] };

export type LibraryBook = {
  id: string;
  title: string;
  author?: string;
  base?: string;
  category?: string;
  audience?: string;
  format?: string;
  lang?: string;
  year?: number;
  chars?: number;
  sections?: number;
};

export type LibraryBooks = { total: number; offset: number; books: LibraryBook[] };

export type LibraryHit = {
  cite_id: string;
  title: string;
  section?: string;
  base?: string;
  book_id?: string;
  page?: number;
  lang?: string;
  url?: string;
  text: string;
};

const listOpts = { retry: false, staleTime: 5 * 60_000, refetchOnWindowFocus: false } as const;

export const useLibraryBasesQuery = () =>
  useQuery<{ bases: LibraryBase[] }>(
    ['libraryBases'],
    () => request.get(`${base()}/bases`) as Promise<{ bases: LibraryBase[] }>,
    listOpts,
  );

export const useLibraryBooksQuery = (filter: { query: string; base: string }) =>
  useInfiniteQuery<LibraryBooks>(
    ['libraryBooks', filter.query, filter.base],
    ({ pageParam = 0 }) => {
      const q = new URLSearchParams({ offset: String(pageParam) });
      if (filter.query) {
        q.set('query', filter.query);
      }
      if (filter.base) {
        q.set('base', filter.base);
      }
      return request.get(`${base()}/books?${q}`) as Promise<LibraryBooks>;
    },
    {
      ...listOpts,
      getNextPageParam: (last) => {
        const next = last.offset + last.books.length;
        return last.books.length > 0 && next < last.total ? next : undefined;
      },
    },
  );

export const useLibrarySearchQuery = (query: string, inBase: string) =>
  useQuery<{ query: string; results: LibraryHit[] }>(
    ['librarySearch', query, inBase],
    () =>
      request.post(`${base()}/search`, { query, base: inBase || undefined }) as Promise<{
        query: string;
        results: LibraryHit[];
      }>,
    { ...listOpts, enabled: query.length > 0 },
  );
