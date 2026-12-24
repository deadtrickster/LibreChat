/**
 * What the app's top banners say about letibot: whether the user's head-api key still works, whether
 * head-api answers at all, and every room `announce` that is pinned. One read feeds both banners, so
 * a revoked key reads as one sentence instead of every panel failing on its own.
 *
 * A pinned `announce` stays up until somebody unpins it; there is no dismiss. A key without the
 * owner marker has no rooms and so no announcements, and an older head without the route has none.
 */
import type { AppConfig } from '@librechat/data-schemas';
import type { LetibotHeadDeps, LetibotRefusal } from './target';
import {
  isPresent,
  letibotHeadCall as headCall,
  resolveLetibotTarget as resolveTarget,
} from './target';

/** How long the banners' read waits for head-api: a head slower than this reads as unreachable. */
export const BANNERS_TIMEOUT_MS = 5_000;
/** The most announcements one read hands on. */
export const MAX_ANNOUNCEMENTS = 10;
/** The longest announcement text passed on; the room keeps 300 characters of a pinned line. */
export const MAX_ANNOUNCEMENT_CHARS = 400;

/** One pinned `announce`: where it was said, by whom, and who pinned it when. */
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
  /** `unreachable`: no answer in time. `error`: an answer that was none of head-api's own. */
  head: 'ok' | 'unreachable' | 'error';
  /** `rejected`: head-api said the key is not one of its own (revoked, rotated, expired). */
  key: 'ok' | 'rejected' | 'no_key';
  announcements: LetibotAnnouncement[];
};

export interface LetibotBannersRequest {
  appConfig?: AppConfig | null;
  userId: string;
  endpoint: string;
}

export type LetibotBannersResult =
  | { ok: true; banners: LetibotBanners }
  | { ok: false; status: number; code: string; message: string };

const whole = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;

/** One announcement from head-api's row, or null for a row that is not one. */
export function parseAnnouncement(value: unknown): LetibotAnnouncement | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const row = value as Record<string, unknown>;
  const seq = whole(row.seq);
  if (!isPresent(row.room) || seq === null || seq === 0 || typeof row.text !== 'string') {
    return null;
  }
  return {
    room: (row.room as string).trim(),
    seq,
    author: typeof row.author === 'string' ? row.author : '',
    ts: whole(row.ts) ?? 0,
    text: row.text.slice(0, MAX_ANNOUNCEMENT_CHARS),
    by: typeof row.by === 'string' ? row.by : '',
    ms: whole(row.ms) ?? 0,
  };
}

const banners = (
  head: LetibotBanners['head'],
  key: LetibotBanners['key'],
  announcements: LetibotAnnouncement[] = [],
): LetibotBannersResult => ({ ok: true, banners: { head, key, announcements } });

/**
 * Read the banners for one user's letibot endpoint. A 401 from head-api is the key; a 403 is a key
 * that is not the owner's, a 404 an older head and a 503 a room coordinator that is down - none of
 * them says anything is wrong with the key, so they answer `ok` with no announcements.
 */
export async function fetchLetibotBanners(
  deps: LetibotHeadDeps,
  request: LetibotBannersRequest,
): Promise<LetibotBannersResult> {
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return refusal(target);
  }
  const answer = await headCall(
    { ...deps, timeoutMs: deps.timeoutMs ?? BANNERS_TIMEOUT_MS },
    target.apiKey,
    `${target.baseURL}/rooms/announcements`,
    { method: 'GET' },
  );
  if (answer === null) {
    return banners('unreachable', 'ok');
  }
  if (answer.status === 401) {
    return banners('ok', 'rejected');
  }
  if ([403, 404, 503].includes(answer.status)) {
    return banners('ok', 'ok');
  }
  if (answer.status !== 200) {
    return banners('error', 'ok');
  }
  const rows = (answer.data as { announcements?: unknown } | null)?.announcements;
  const parsed = Array.isArray(rows)
    ? rows.map(parseAnnouncement).filter((row): row is LetibotAnnouncement => row !== null)
    : [];
  return banners('ok', 'ok', parsed.slice(0, MAX_ANNOUNCEMENTS));
}

/** A user with no stored key has nothing to warn about; any other target refusal is the request's. */
function refusal(target: LetibotRefusal): LetibotBannersResult {
  if (target.error === 'no_user_key') {
    return banners('ok', 'no_key');
  }
  const code = /^[a-z][a-z_]*$/.test(target.error) ? target.error : 'bad_request';
  return { ok: false, status: target.status, code, message: target.error };
}
