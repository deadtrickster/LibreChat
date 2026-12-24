/**
 * The top banners' read: whether the user's letibot key still works, whether head-api answers, and
 * the room announcements pinned until somebody resolves them. One call per visible tab per minute,
 * asked again at once when any letibot read fails, so a dead key is named before the next poll.
 */
import { useQuery } from '@tanstack/react-query';
import { apiBaseUrl, request } from 'librechat-data-provider';

export type LetibotAnnouncement = {
  room: string;
  seq: number;
  author: string;
  ts: number;
  text: string;
  by: string;
  ms: number;
};

export type LetibotBanners = {
  head: 'ok' | 'unreachable' | 'error';
  key: 'ok' | 'rejected' | 'no_key';
  announcements: LetibotAnnouncement[];
};

/** How often a visible tab reads the banners. A hidden tab does not read at all. */
export const BANNERS_POLL_MS = 60_000;

export const letibotBannersKey = (endpoint: string) => ['letibotBanners', endpoint];

export const letibotBannersUrl = (endpoint: string) =>
  `${apiBaseUrl()}/api/letibot/banners?endpoint=${encodeURIComponent(endpoint)}`;

const HEAD_STATES = ['ok', 'unreachable', 'error'] as const;
const KEY_STATES = ['ok', 'rejected', 'no_key'] as const;

/** The route's answer, read defensively: anything it does not say is the quiet state. */
export function parseBanners(value: unknown): LetibotBanners {
  const body = (value ?? {}) as Record<string, unknown>;
  const head = HEAD_STATES.find((s) => s === body.head) ?? 'ok';
  const key = KEY_STATES.find((s) => s === body.key) ?? 'ok';
  const rows = Array.isArray(body.announcements) ? body.announcements : [];
  const announcements = rows.filter(
    (row): row is LetibotAnnouncement =>
      typeof row === 'object' &&
      row !== null &&
      typeof (row as LetibotAnnouncement).room === 'string' &&
      typeof (row as LetibotAnnouncement).seq === 'number' &&
      typeof (row as LetibotAnnouncement).text === 'string',
  );
  return { head, key, announcements };
}

export async function fetchLetibotBanners(endpoint: string): Promise<LetibotBanners> {
  return parseBanners(await request.get(letibotBannersUrl(endpoint)));
}

export function useLetibotBannersQuery(endpoint: string) {
  return useQuery({
    queryKey: letibotBannersKey(endpoint),
    queryFn: () => fetchLetibotBanners(endpoint),
    enabled: endpoint !== '',
    retry: false,
    refetchOnWindowFocus: true,
    refetchInterval: BANNERS_POLL_MS,
    refetchIntervalInBackground: false,
  });
}
