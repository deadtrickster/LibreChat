import type { LetibotRoomMessage, LetibotSeat } from '~/data-provider/Letibot/rooms';
import { isOwnLine, OPERATOR } from './model';

/** Lines from one author closer than this read as one group: one name, one avatar, one time. */
export const GROUP_GAP_S = 5 * 60;

/** A line's time in seconds: the room prints seconds, a seat that printed milliseconds is read too. */
export function lineSeconds(ts: number): number {
  if (!Number.isFinite(ts) || ts <= 0) {
    return 0;
  }
  return ts < 1e11 ? ts : Math.floor(ts / 1000);
}

export function lineDate(ts: number): Date | null {
  const s = lineSeconds(ts);
  return s === 0 ? null : new Date(s * 1000);
}

/** The local calendar day of a date, as `YYYY-MM-DD`: what a day separator is keyed on. */
export function dayKey(date: Date): string {
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${m}-${d}`;
}

export type TimelineDay = { type: 'day'; key: string; day: string; ts: number };
export type TimelineGroup = {
  type: 'group';
  key: string;
  author: string;
  /** The author's seat kind: `operator` is a person, anything else an agent or plumbing. */
  kind: string;
  own: boolean;
  lines: LetibotRoomMessage[];
};
export type TimelineItem = TimelineDay | TimelineGroup;

/**
 * The room's lines as a chat draws them: a day separator before each new local day, and the
 * lines in groups of one author with no gap over `GROUP_GAP_S`. A line with no time joins the
 * group before it and never opens a day.
 */
export function buildTimeline(rows: LetibotRoomMessage[], you: string): TimelineItem[] {
  const items: TimelineItem[] = [];
  let day = '';
  let group: TimelineGroup | null = null;
  let lastTs = 0;
  for (const row of rows) {
    const date = lineDate(row.ts);
    const ts = lineSeconds(row.ts);
    if (date != null && dayKey(date) !== day) {
      day = dayKey(date);
      items.push({ type: 'day', key: `day-${day}`, day, ts });
      group = null;
    }
    const joins =
      group != null && group.author === row.author && (ts === 0 || ts - lastTs <= GROUP_GAP_S);
    if (!joins || group == null) {
      group = {
        type: 'group',
        key: `g-${row.seq}`,
        author: row.author,
        kind: row.kind,
        own: isOwnLine(row.author, you),
        lines: [],
      };
      items.push(group);
    }
    group.lines.push(row);
    if (ts !== 0) {
      lastTs = ts;
    }
  }
  return items;
}

/** `HH:mm` on a 24-hour clock in every locale. */
export function timeLabel(ts: number, locale: string): string {
  const date = lineDate(ts);
  if (date == null) {
    return '';
  }
  return new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
}

/** The full date and time with seconds, for a line's details. */
export function exactTime(ts: number, locale: string): string {
  const date = lineDate(ts);
  if (date == null) {
    return '';
  }
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).format(date);
}

export type DayWord = 'today' | 'yesterday' | null;

/** Whether a day reads as a word (today, yesterday) or as its date. */
export function dayWord(day: string, now: Date): DayWord {
  if (day === dayKey(now)) {
    return 'today';
  }
  const before = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  return day === dayKey(before) ? 'yesterday' : null;
}

/** A day that is not today or yesterday: weekday and date, the year only when it is not this one. */
export function dayDate(ts: number, now: Date, locale: string): string {
  const date = lineDate(ts);
  if (date == null) {
    return '';
  }
  return new Intl.DateTimeFormat(locale, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  }).format(date);
}

/** `name@box` without the box: what a person reads. */
export function shortName(handle: string): string {
  const at = handle.lastIndexOf('@');
  return at > 0 ? handle.slice(0, at) : handle;
}

/** Up to two letters for an avatar: the first letter of each of the first two words. */
export function initials(handle: string): string {
  const words = shortName(handle)
    .split(/[\s._-]+/)
    .map((word) => word.replace(/^[^\p{L}\p{N}]+/u, ''))
    .filter((word) => word !== '');
  const letters = words.slice(0, 2).map((word) => Array.from(word)[0]);
  return letters.join('').toUpperCase() || '?';
}

/** How many colours an avatar is drawn from: the theme's chart series. */
export const AVATAR_TONES = 8;

/** A colour from the handle, so a seat keeps its colour everywhere it appears. */
export function avatarTone(handle: string): number {
  let hash = 0;
  for (const ch of shortName(handle)) {
    hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  }
  return hash % AVATAR_TONES;
}

/** People speak from an `operator` seat; every other kind is an agent, a harness or plumbing. */
export const isPerson = (kind: string): boolean => kind === OPERATOR;

export type Presence = 'live' | 'held' | 'asleep';

/**
 * A seat's presence from `who`: held when its agent cannot act now (rate limited, provider
 * error, waiting on someone), asleep when it is not connected or stopped. Null when the seat is
 * not listed, which says nothing either way.
 */
export function seatPresence(seat: LetibotSeat | undefined | null): Presence | null {
  if (seat == null) {
    return null;
  }
  const state = seat.state ?? '';
  if (!seat.connected || state === 'stopped') {
    return 'asleep';
  }
  if (state === 'rate_limited' || state === 'provider_error' || state === 'waiting') {
    return 'held';
  }
  return 'live';
}

/** The seat a handle names in `who`, by its whole handle or by the name without its box. */
export function findSeat(seats: LetibotSeat[], handle: string): LetibotSeat | undefined {
  return (
    seats.find((seat) => seat.name === handle || seat.id === handle) ??
    seats.find((seat) => shortName(seat.name) === shortName(handle))
  );
}

/** The newest distinct authors of a room other than the reader, newest first, for a facepile. */
export function recentAuthors(rows: LetibotRoomMessage[], you: string, max = 4): string[] {
  const seen: string[] = [];
  for (let i = rows.length - 1; i >= 0 && seen.length < max; i--) {
    const author = rows[i].author;
    if (!isOwnLine(author, you) && !seen.includes(author)) {
      seen.push(author);
    }
  }
  return seen;
}

/** The first words of a line, for a reply's quote of its root. */
export function snippet(text: string, max = 80): string {
  const flat = text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/```[^\n`]*\n?/g, ' ')
    .replace(/[`*_>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
