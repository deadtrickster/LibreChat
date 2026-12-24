/**
 * Which signal goes where, and the morning digest, as plain functions of data and a clock.
 *
 * Each kind of signal is realtime (pushed now), digest (kept for the morning) or off, per user.
 * Quiet hours turn realtime into digest, except a room blocker addressed to the operator. The
 * digest is built from what was recorded, with no model; phrasing it is the caller's option.
 */
import type { LetibotAttentionItem } from './attention';
import type { LetibotRoomMessage } from './rooms';

export const SIGNAL_KINDS = [
  'card',
  'ask',
  'done',
  'failed',
  'notice',
  'mention',
  'reminder',
] as const;
export type SignalKind = (typeof SIGNAL_KINDS)[number];

export const SIGNAL_MODES = ['realtime', 'digest', 'off'] as const;
export type SignalMode = (typeof SIGNAL_MODES)[number];

export type SignalPrefs = {
  kinds: Record<SignalKind, SignalMode>;
  quiet: { on: boolean; start: string; end: string };
  digest: { on: boolean; at: string };
  /** An IANA zone, so "07:30" is the reader's morning and not the server's. */
  tz: string;
};

export const DEFAULT_SIGNAL_PREFS: SignalPrefs = {
  kinds: {
    card: 'realtime',
    ask: 'realtime',
    done: 'digest',
    failed: 'realtime',
    notice: 'digest',
    mention: 'realtime',
    reminder: 'realtime',
  },
  quiet: { on: true, start: '22:00', end: '07:00' },
  digest: { on: true, at: '07:30' },
  tz: 'UTC',
};

const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isClock(value: unknown): value is string {
  return typeof value === 'string' && CLOCK.test(value);
}

export function clockMinutes(clock: string): number {
  const match = CLOCK.exec(clock);
  return match ? Number(match[1]) * 60 + Number(match[2]) : 0;
}

export function isTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || value === '' || value.length > 64) {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** A stored or posted prefs object made whole: every unknown or broken field takes its default. */
export function normalizeSignalPrefs(
  input: unknown,
  base: SignalPrefs = DEFAULT_SIGNAL_PREFS,
): SignalPrefs {
  const given = (typeof input === 'object' && input !== null ? input : {}) as Record<
    string,
    unknown
  >;
  const kindsIn = (given.kinds ?? {}) as Record<string, unknown>;
  const kinds = { ...base.kinds };
  for (const kind of SIGNAL_KINDS) {
    const mode = kindsIn[kind];
    if (typeof mode === 'string' && (SIGNAL_MODES as readonly string[]).includes(mode)) {
      kinds[kind] = mode as SignalMode;
    }
  }
  const quietIn = (given.quiet ?? {}) as Record<string, unknown>;
  const digestIn = (given.digest ?? {}) as Record<string, unknown>;
  return {
    kinds,
    quiet: {
      on: typeof quietIn.on === 'boolean' ? quietIn.on : base.quiet.on,
      start: isClock(quietIn.start) ? quietIn.start : base.quiet.start,
      end: isClock(quietIn.end) ? quietIn.end : base.quiet.end,
    },
    digest: {
      on: typeof digestIn.on === 'boolean' ? digestIn.on : base.digest.on,
      at: isClock(digestIn.at) ? digestIn.at : base.digest.at,
    },
    tz: isTimeZone(given.tz) ? given.tz : base.tz,
  };
}

/** The reader's local date (`YYYY-MM-DD`) and minute of the day at `now`. */
export function localClock(nowMs: number, tz: string): { day: string; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: isTimeZone(tz) ? tz : 'UTC',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(nowMs));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  return {
    day: `${get('year')}-${get('month')}-${get('day')}`,
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
  };
}

/** Inside quiet hours: a window that may cross midnight, start inclusive, end exclusive. */
export function inQuietHours(prefs: SignalPrefs, nowMs: number): boolean {
  if (!prefs.quiet.on) {
    return false;
  }
  const start = clockMinutes(prefs.quiet.start);
  const end = clockMinutes(prefs.quiet.end);
  if (start === end) {
    return false;
  }
  const { minutes } = localClock(nowMs, prefs.tz);
  return start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
}

export type SignalRoute = 'push' | 'digest' | 'drop';

/** Where one signal goes now. A blocker addressed to the operator rings through quiet hours. */
export function routeSignal(
  prefs: SignalPrefs,
  kind: SignalKind,
  nowMs: number,
  options: { blocker?: boolean } = {},
): SignalRoute {
  const mode = prefs.kinds[kind] ?? 'realtime';
  if (mode === 'off') {
    return 'drop';
  }
  if (mode === 'digest') {
    return 'digest';
  }
  if (options.blocker !== true && inQuietHours(prefs, nowMs)) {
    return 'digest';
  }
  return 'push';
}

/** The morning digest is due once a local day, at or after its time. */
export function digestDue(prefs: SignalPrefs, nowMs: number, lastDay: string | null): boolean {
  if (!prefs.digest.on) {
    return false;
  }
  const { day, minutes } = localClock(nowMs, prefs.tz);
  return minutes >= clockMinutes(prefs.digest.at) && lastDay !== day;
}

/** The items whose id was not in the last read: what is new since. */
export function newAttention(
  seen: Iterable<string>,
  items: LetibotAttentionItem[],
): LetibotAttentionItem[] {
  const known = new Set(seen);
  return items.filter((item) => !known.has(item.id));
}

/** The signal kind an attention item raises, or null for one that is listed but never pushed. */
export function attentionKind(item: LetibotAttentionItem): SignalKind | null {
  switch (item.kind) {
    case 'card':
      return 'card';
    case 'blocker':
      return 'mention';
    case 'board':
      return 'ask';
    case 'notice':
      return 'notice';
    default:
      return null;
  }
}

export type SessionRow = { id: string; model_id?: string; title?: string; state?: string };
export type SessionChange = { kind: 'done' | 'failed'; id: string; name: string };

/** A session that was working and is now idle finished; one that was working and stopped failed. */
export function sessionChanges(
  before: Record<string, string>,
  rows: SessionRow[],
): SessionChange[] {
  const out: SessionChange[] = [];
  for (const row of rows) {
    const was = before[row.id];
    if (was !== 'running' && was !== 'asking') {
      continue;
    }
    const name = (row.title ?? '').trim() || row.model_id || row.id;
    if (row.state === 'idle') {
      out.push({ kind: 'done', id: row.id, name });
    } else if (row.state === 'stopped') {
      out.push({ kind: 'failed', id: row.id, name });
    }
  }
  return out;
}

export type RoomSignal = {
  kind: 'mention' | 'reminder';
  room: string;
  seq: number;
  author: string;
  text: string;
};

const OPERATOR = 'operator';

/** Does a line name the operator with an `@` handle? The room's own reading of a mention. */
export function namesOperator(text: string): boolean {
  return /(^|[^A-Za-z0-9_])@operator\b/i.test(text);
}

/**
 * What a room's new lines ask of the operator: a line to or naming the operator is a mention, a
 * harness line to the operator is a reminder. The operator's own lines are never a signal, and a
 * `blocker` is the attention list's, which keeps it until it is answered.
 */
export function roomSignals(room: string, messages: LetibotRoomMessage[]): RoomSignal[] {
  const out: RoomSignal[] = [];
  for (const m of messages) {
    if (m.author === OPERATOR || m.say === 'blocker') {
      continue;
    }
    const toMe = m.to === OPERATOR || namesOperator(m.text);
    if (!toMe) {
      continue;
    }
    out.push({
      kind: m.kind === 'harness' ? 'reminder' : 'mention',
      room,
      seq: m.seq,
      author: m.author,
      text: m.text,
    });
  }
  return out;
}

/** The `decision` lines among a room's new lines: what a digest ranks first. */
export function roomDecisions(room: string, messages: LetibotRoomMessage[]): DigestDecision[] {
  return messages
    .filter((m) => m.say === 'decision')
    .map((m) => ({ room, seq: m.seq, author: m.author, text: m.text, ts: m.ts }));
}

export type DigestDecision = {
  room: string;
  seq: number;
  author: string;
  text: string;
  ts: number;
};
export type DigestEntry = {
  kind: SignalKind;
  title: string;
  body: string;
  at: number;
  id?: string;
};

export type DigestInput = {
  sinceMs: number;
  nowMs: number;
  /** What is waiting right now, from the attention list. */
  waiting: LetibotAttentionItem[];
  /** Signals kept for the digest since the last one. */
  entries: DigestEntry[];
  decisions: DigestDecision[];
};

export type Digest = {
  title: string;
  text: string;
  counts: { waiting: number; done: number; failed: number; decisions: number; other: number };
};

const LINE_CAP = 160;

function oneLine(value: string): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  return flat.length > LINE_CAP ? `${flat.slice(0, LINE_CAP - 1)}…` : flat;
}

function age(nowMs: number, sinceMs: number): string {
  if (sinceMs <= 0 || nowMs <= sinceMs) {
    return '';
  }
  const minutes = Math.floor((nowMs - sinceMs) / 60_000);
  if (minutes < 60) {
    return ` (${minutes}m)`;
  }
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? ` (${hours}h)` : ` (${Math.floor(hours / 24)}d)`;
}

/** The digest as markdown, from data alone: waiting, failed, finished, decisions, the rest. */
export function buildDigest(input: DigestInput): Digest {
  const { nowMs, waiting, entries, decisions } = input;
  const done = entries.filter((e) => e.kind === 'done');
  const failed = entries.filter((e) => e.kind === 'failed');
  const other = entries.filter((e) => e.kind !== 'done' && e.kind !== 'failed');
  const lines: string[] = [];
  const section = (heading: string, rows: string[]) => {
    if (rows.length === 0) {
      return;
    }
    lines.push(`**${heading}**`, ...rows.map((row) => `- ${row}`), '');
  };
  section(
    `Waiting on you (${waiting.length})`,
    waiting.map(
      (item) =>
        `${oneLine(item.title || item.kind)}${item.body ? ` - ${oneLine(item.body)}` : ''}${age(nowMs, item.since_ms)}`,
    ),
  );
  section(
    `Failed (${failed.length})`,
    failed.map((e) => oneLine(`${e.title}${e.body ? ` - ${e.body}` : ''}`)),
  );
  section(
    `Finished (${done.length})`,
    done.map((e) => oneLine(e.title)),
  );
  section(
    `Decisions (${decisions.length})`,
    [...decisions]
      .sort((a, b) => a.seq - b.seq)
      .map((d) => oneLine(`${d.author} in ${d.room}: ${d.text}`)),
  );
  section(
    `Also (${other.length})`,
    other.map((e) => oneLine(`${e.title}${e.body ? ` - ${e.body}` : ''}`)),
  );
  if (lines.length === 0) {
    lines.push('Nothing waited, finished or was decided since the last digest.');
  }
  const counts = {
    waiting: waiting.length,
    done: done.length,
    failed: failed.length,
    decisions: decisions.length,
    other: other.length,
  };
  const head = [
    counts.waiting > 0 ? `${counts.waiting} waiting` : '',
    counts.failed > 0 ? `${counts.failed} failed` : '',
    counts.done > 0 ? `${counts.done} finished` : '',
    counts.decisions > 0 ? `${counts.decisions} decided` : '',
  ].filter(Boolean);
  return {
    title: head.length > 0 ? `Morning digest: ${head.join(', ')}` : 'Morning digest: all quiet',
    text: lines.join('\n').trim(),
    counts,
  };
}

/** The one-line lock-screen body of a digest push. */
export function digestPushBody(digest: Digest): string {
  const { counts } = digest;
  const parts = [
    `${counts.waiting} waiting`,
    `${counts.failed} failed`,
    `${counts.done} finished`,
    `${counts.decisions} decisions`,
  ];
  return parts.join(' · ');
}
