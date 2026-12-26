import type { LetibotAttentionItem } from '~/data-provider/Letibot/attention';

/** The card kinds answered with a value, in the session's own dock and never from this list. */
const VALUE_KINDS = ['sudo', 'secret', 'text'];

export type CardChoice = { index: number; label: string; kind?: string };

/** The choices a card offers here: never `allow_always`, which writes a rule and belongs in its session. */
export function cardChoices(item: LetibotAttentionItem): CardChoice[] {
  const choices = item.card?.choices;
  if (!Array.isArray(choices)) {
    return [];
  }
  return choices
    .filter(
      (c): c is CardChoice =>
        typeof c === 'object' &&
        c !== null &&
        Number.isInteger((c as CardChoice).index) &&
        typeof (c as CardChoice).label === 'string',
    )
    .filter((c) => c.kind !== 'allow_always');
}

export function isValueCard(item: LetibotAttentionItem): boolean {
  return item.kind === 'card' && VALUE_KINDS.includes(String(item.card?.kind ?? ''));
}

export function freeReply(item: LetibotAttentionItem): boolean {
  return item.kind === 'card' && item.card?.free_reply === true;
}

/** What the list counts on the badge: everything listed, each item once. */
export function attentionCount(items: LetibotAttentionItem[]): number {
  return new Set(items.map((item) => item.id)).size;
}

/** How long an item has waited, as a short word: `now`, `5m`, `3h`, `2d`; empty when unknown. */
export function waitedFor(nowMs: number, sinceMs: number): string {
  if (!Number.isFinite(sinceMs) || sinceMs <= 0) {
    return '';
  }
  const minutes = Math.max(0, Math.floor((nowMs - sinceMs) / 60_000));
  if (minutes < 1) {
    return 'now';
  }
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/** Who or what the item is from, for the line under its title. */
export function itemSource(item: LetibotAttentionItem): string {
  if (item.kind === 'blocker') {
    return [item.author, item.room].filter(Boolean).join(' · ');
  }
  if (item.kind === 'board' || item.kind === 'external') {
    return item.seat ?? item.seat_id ?? '';
  }
  return item.from ?? item.model ?? '';
}

/** The digest's markdown as lines a list can draw: headings without their stars, bullets kept. */
export function digestLines(text: string): Array<{ heading: boolean; text: string }> {
  return text
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '')
    .map((line) => {
      const heading = /^\*\*.+\*\*$/.test(line.trim());
      return { heading, text: heading ? line.trim().slice(2, -2) : line };
    });
}

/** The app badge an installed app shows: the count, or cleared at zero. Best effort only. */
export function setAppBadge(count: number): void {
  const nav = (typeof navigator !== 'undefined' ? navigator : null) as
    | (Navigator & {
        setAppBadge?: (n?: number) => Promise<void>;
        clearAppBadge?: () => Promise<void>;
      })
    | null;
  if (nav == null) {
    return;
  }
  try {
    if (count > 0) {
      void nav.setAppBadge?.(count)?.catch(() => undefined);
    } else {
      void nav.clearAppBadge?.()?.catch(() => undefined);
    }
  } catch {
    /* A browser without app badges draws none. */
  }
}
