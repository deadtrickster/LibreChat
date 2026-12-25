import type { LetibotSeatNeed, LetibotSeatTodo } from '~/data-provider/Letibot/seats';

/** The views a board offers, in the order the filter bar draws them. */
export const BOARD_FILTERS = ['for_you', 'doing', 'open', 'mine', 'quiet', 'done'] as const;
export type BoardFilter = (typeof BOARD_FILTERS)[number];

/** An open row with nothing newer than this behind it reads as quiet. */
export const QUIET_AFTER_MS = 24 * 60 * 60 * 1000;

/** The TUI's separator between a row's title and its detail. */
const DETAIL_SEPARATOR = ' — ';

export type RowWords = { title: string; detail: string };

/** A row's title and the detail after ` — `; a row without one is all title. */
export function rowWords(content: string): RowWords {
  const at = content.indexOf(DETAIL_SEPARATOR);
  if (at <= 0) {
    return { title: content.trim(), detail: '' };
  }
  return {
    title: content.slice(0, at).trim(),
    detail: content.slice(at + DETAIL_SEPARATOR.length).trim(),
  };
}

export const rowIsDone = (row: LetibotSeatTodo): boolean =>
  row.status === 'completed' || row.status === 'cancelled';

export const rowIsMine = (row: LetibotSeatTodo): boolean => row.by === 'operator';

/** An open question for the operator, unanswered: the row waits on them. */
export const rowWaitsOnYou = (row: LetibotSeatTodo): boolean =>
  !rowIsDone(row) && row.needs.some((need) => need.kind === 'operator' && need.content !== '');

/** The waits drawn as chips: an answered question is history and reads in the detail. */
export const chipWaits = (row: LetibotSeatTodo): LetibotSeatNeed[] =>
  row.needs.filter((need) => need.kind !== 'answered');

/**
 * When a letibot session started, from its id: `s-` and the start in nanoseconds. Any other id,
 * or a number outside the years a session can have, says nothing.
 */
export function sessionStartMs(id: string): number | null {
  const match = /^(?:[\w.-]+\/)?s-(\d{16,20})$/.exec(id.trim());
  if (match == null) {
    return null;
  }
  const ms = Number(match[1]) / 1e6;
  const from = Date.UTC(2024, 0, 1);
  const to = Date.UTC(2100, 0, 1);
  return ms >= from && ms < to ? Math.floor(ms) : null;
}

/** The newest time a row's waits carry, or null when none carries one. */
export function rowTimeMs(row: LetibotSeatTodo): number | null {
  let newest: number | null = null;
  for (const need of row.needs) {
    let at: number | null = null;
    if (need.kind === 'external' && typeof need.since_ms === 'number') {
      at = need.since_ms;
    } else if (need.kind === 'child') {
      at = sessionStartMs(need.ref ?? need.content);
    }
    if (at != null && (newest == null || at > newest)) {
      newest = at;
    }
  }
  return newest;
}

/**
 * An open row nobody is on: not in progress, not set aside, not asking the operator, and the newest thing it
 * waits on is older than a day. A row with no dated wait is never called quiet.
 */
export function rowIsQuiet(row: LetibotSeatTodo, now: number): boolean {
  if (
    rowIsDone(row) ||
    row.status === 'in_progress' ||
    row.status === 'postponed' ||
    rowWaitsOnYou(row)
  ) {
    return false;
  }
  const at = rowTimeMs(row);
  return at != null && now - at > QUIET_AFTER_MS;
}

export function rowMatches(row: LetibotSeatTodo, filter: BoardFilter, now: number): boolean {
  switch (filter) {
    case 'for_you':
      return rowWaitsOnYou(row);
    case 'doing':
      return row.status === 'in_progress';
    case 'open':
      return !rowIsDone(row);
    case 'mine':
      return rowIsMine(row) && !rowIsDone(row);
    case 'quiet':
      return rowIsQuiet(row, now);
    case 'done':
      return rowIsDone(row);
  }
}

export type BoardCounts = Record<BoardFilter, number>;

export function boardCounts(rows: LetibotSeatTodo[], now: number): BoardCounts {
  const counts = Object.fromEntries(BOARD_FILTERS.map((f) => [f, 0])) as BoardCounts;
  for (const row of rows) {
    for (const filter of BOARD_FILTERS) {
      if (rowMatches(row, filter, now)) {
        counts[filter] += 1;
      }
    }
  }
  return counts;
}

/** Questions first, then rows in progress, open, set aside, finished. */
function band(row: LetibotSeatTodo): number {
  if (rowWaitsOnYou(row)) {
    return 0;
  }
  switch (row.status) {
    case 'in_progress':
      return 1;
    case 'pending':
      return 2;
    case 'postponed':
      return 3;
    default:
      return 4;
  }
}

/**
 * The order a board is read in: by band, newest first inside a band. A board appends, so a
 * row's place is its age and the newest row is the last one.
 */
export function sortRows(rows: LetibotSeatTodo[]): LetibotSeatTodo[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => band(a.row) - band(b.row) || b.index - a.index)
    .map(({ row }) => row);
}

/** The rows one view shows, in reading order; `query` matches words, case aside. */
export function visibleRows(
  rows: LetibotSeatTodo[],
  filter: BoardFilter,
  query: string,
  now: number,
): LetibotSeatTodo[] {
  const words = query.trim().toLowerCase();
  return sortRows(
    rows.filter(
      (row) =>
        rowMatches(row, filter, now) &&
        (words === '' ||
          row.content.toLowerCase().includes(words) ||
          row.needs.some((need) => need.content.toLowerCase().includes(words))),
    ),
  );
}

/** The view a board opens on: the operator's questions when there are any. */
export const defaultFilter = (counts: BoardCounts): BoardFilter =>
  counts.for_you > 0 ? 'for_you' : 'open';

/** A long id cut to its tail, the part a person tells sessions apart by. */
export function shortId(id: string): string {
  const bare = id.includes('/') ? id.slice(id.lastIndexOf('/') + 1) : id;
  return bare.length > 10 ? `${bare.slice(0, 2)}…${bare.slice(-4)}` : bare;
}

/** An age in its largest whole unit: `45s`, `12m`, `3h`, `5d`. */
export function ageWords(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) {
    return `${s}s`;
  }
  if (s < 3600) {
    return `${Math.floor(s / 60)}m`;
  }
  if (s < 86400) {
    return `${Math.floor(s / 3600)}h`;
  }
  return `${Math.floor(s / 86400)}d`;
}

/** Words cut to `max` characters at a word where one is near, with an ellipsis. */
export function clip(words: string, max: number): string {
  const text = words.trim();
  if (text.length <= max) {
    return text;
  }
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Where a wait chip leads: a session's chat, a row on this board, another seat's board. */
export type WaitTarget =
  | { type: 'session'; id: string }
  | { type: 'row'; content: string }
  | { type: 'seat'; seat: string }
  | null;

export type WaitChip = {
  kind: string;
  /** The short words on the chip. */
  label: string;
  /** Everything the wait says, for the tooltip and the unfolded row. */
  full: string;
  target: WaitTarget;
  /** How long an external wait has stood. */
  ageMs: number | null;
};

/** One wait as a chip: what it is, where it leads, and how old it is when that is known. */
export function waitChip(need: LetibotSeatNeed, now: number): WaitChip {
  const ref = (need.ref ?? '').trim();
  const words = need.content.trim();
  switch (need.kind) {
    case 'child': {
      const id = ref || words;
      return {
        kind: 'child',
        label: shortId(id),
        full: id,
        target: { type: 'session', id },
        ageMs: null,
      };
    }
    case 'row':
      return {
        kind: 'row',
        label: clip(rowWords(words).title, 40),
        full: words,
        target: { type: 'row', content: words },
        ageMs: null,
      };
    case 'todo': {
      const seat = need.seat ?? '';
      return {
        kind: 'todo',
        label: clip(`${seat.split('@')[0]}: ${rowWords(words).title}`, 40),
        full: `${seat}: ${words}`,
        target: seat !== '' ? { type: 'seat', seat } : null,
        ageMs: null,
      };
    }
    case 'external':
      return {
        kind: 'external',
        label: clip(words || 'external', 40),
        full: words,
        target: null,
        ageMs: typeof need.since_ms === 'number' ? Math.max(0, now - need.since_ms) : null,
      };
    case 'operator':
      return { kind: 'operator', label: '', full: words, target: null, ageMs: null };
    default: {
      const label = ref || words || need.kind;
      return {
        kind: need.kind,
        label: clip(label, 32),
        full: words || ref,
        target: null,
        ageMs: null,
      };
    }
  }
}
