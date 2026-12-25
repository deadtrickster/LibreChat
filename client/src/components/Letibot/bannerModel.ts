import type { LetibotAnnouncement, LetibotBanners } from '~/data-provider/Letibot/banners';

/** One banner at the top of the app. `restarting` is this app's own server, the rest are letibot's. */
export type TopBanner =
  | { id: 'restarting'; level: 'warn' }
  | { id: 'key'; level: 'error' }
  | { id: 'head'; level: 'warn'; head: 'unreachable' | 'error' }
  | { id: string; level: 'info'; announcement: LetibotAnnouncement };

/**
 * What the top of the app says, most urgent first. While this app's own server is away nothing
 * else is said: every other answer is stale until it is back. A rejected key hides the head line,
 * because the head answered to say the key is wrong.
 */
export function topBanners(serverDown: boolean, banners: LetibotBanners | undefined): TopBanner[] {
  if (serverDown) {
    return [{ id: 'restarting', level: 'warn' }];
  }
  if (banners == null) {
    return [];
  }
  const out: TopBanner[] = [];
  if (banners.key === 'rejected') {
    out.push({ id: 'key', level: 'error' });
  } else if (banners.head !== 'ok') {
    out.push({ id: 'head', level: 'warn', head: banners.head });
  }
  const newestPinFirst = [...banners.announcements].sort((a, b) => b.ms - a.ms);
  for (const announcement of newestPinFirst) {
    out.push({ id: `${announcement.room}#${announcement.seq}`, level: 'info', announcement });
  }
  return out;
}

/** A query key this app's letibot reads are filed under, other than the banners' own. */
export function isLetibotRead(queryKey: readonly unknown[]): boolean {
  const head = queryKey[0];
  return typeof head === 'string' && head.startsWith('letibot') && head !== 'letibotBanners';
}

/** A line's words as compared with a pin: no quote marks or quote prefix, one space between words. */
export function announcementText(text: string): string {
  return text
    .replace(/^\s*>\s?/, '')
    .trim()
    .replace(/^["“”«](.*)["“”»]$/s, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * An announcement's text in runs, a code span on its own, so a line can draw the span as code
 * instead of its backticks: a one-line banner renders no markdown.
 */
export function announcementRuns(text: string): { code: boolean; text: string }[] {
  const runs: { code: boolean; text: string }[] = [];
  let last = 0;
  for (const match of text.matchAll(/(`+)([^`]+)\1/g)) {
    const at = match.index ?? 0;
    if (at > last) {
      runs.push({ code: false, text: text.slice(last, at) });
    }
    runs.push({ code: true, text: match[2] ?? '' });
    last = at + match[0].length;
  }
  if (last < text.length) {
    runs.push({ code: false, text: text.slice(last) });
  }
  return runs;
}

/** The same words as one plain string, for a title. */
export function announcementPlain(text: string): string {
  return announcementRuns(text)
    .map((run) => run.text)
    .join('');
}

/** Whether a line says exactly what a pinned announcement says: the banner already shows it. */
export function repeatsAnnouncement(
  text: string | undefined,
  announcements: readonly LetibotAnnouncement[],
): boolean {
  if (text == null || announcements.length === 0) {
    return false;
  }
  const words = announcementText(text);
  return words !== '' && announcements.some((a) => announcementText(a.text) === words);
}
