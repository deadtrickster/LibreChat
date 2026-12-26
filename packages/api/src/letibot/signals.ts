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
  /** For a room signal: the room and who said it. */
  room?: string;
  author?: string;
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

/** One question waiting on the operator: the question first, then who asks. */
export type DigestWaiting = {
  /** The attention item's id, so a client can draw that item's own answer buttons. */
  id: string;
  kind: string;
  question: string;
  source: string;
  /** The board row or session the question belongs to, shown only on expand. */
  context: string;
  since_ms: number;
  options: string[];
};

/** One line of a section; `count` is how many signals it stands for. */
export type DigestLine = { text: string; count: number; detail: string };

/** Room lines to the operator, as counts: the rooms and DM panes already hold the words. */
export type DigestMessages = {
  dm: number;
  peers: string[];
  rooms: Array<{ room: string; count: number }>;
};

export type DigestSections = {
  waiting: DigestWaiting[];
  failed: DigestLine[];
  done: DigestLine[];
  decisions: DigestLine[];
  also: DigestLine[];
  messages: DigestMessages;
};

export type Digest = DigestSections & {
  title: string;
  text: string;
  counts: { waiting: number; done: number; failed: number; decisions: number; other: number };
};

const LINE_CAP = 160;
const DM_ROOM = 'dm';

function flat(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function oneLine(value: string): string {
  const line = flat(value);
  return line.length > LINE_CAP ? `${line.slice(0, LINE_CAP - 1)}…` : line;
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

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Who asks, short: the seat, the session or the room line's author. */
function sourceOf(item: LetibotAttentionItem): string {
  switch (item.kind) {
    case 'card':
      return str(item.card?.seat) || item.from || item.model || '';
    case 'blocker':
      return [item.author, item.room].filter(Boolean).join(' in ');
    case 'board':
    case 'external':
      return item.seat || item.seat_id || '';
    case 'notice':
      return flat(item.title) || item.model || '';
    default:
      return item.from || item.model || item.seat || '';
  }
}

/** The row a board question sits on; a session's own card and a blocker have none worth showing. */
function contextOf(item: LetibotAttentionItem): string {
  if (item.kind === 'card') {
    return flat(str(item.card?.board_row));
  }
  if (item.kind === 'board' || item.kind === 'external') {
    return flat(item.title);
  }
  return '';
}

function optionsOf(item: LetibotAttentionItem): string[] {
  if (item.kind === 'card' && Array.isArray(item.card?.choices)) {
    return (item.card?.choices as unknown[])
      .map((c) =>
        typeof c === 'object' && c !== null ? str((c as { label?: unknown }).label) : str(c),
      )
      .filter((label) => label !== '');
  }
  return item.options ?? [];
}

/** A board question and the card it was relayed as are one question: same seat, same words. */
function questionKey(item: LetibotAttentionItem): string {
  const seat = str(item.card?.seat_id) || item.seat_id || sourceOf(item);
  return `${seat}\u0000${flat(item.body || item.title).toLowerCase()}`;
}

/** The card, carrying its board twin's full row where the card has only the shortened title. */
function withRow(card: LetibotAttentionItem, board: LetibotAttentionItem): LetibotAttentionItem {
  const row = flat(board.title);
  if (row.length <= flat(str(card.card?.board_row)).length) {
    return card;
  }
  return { ...card, card: { ...(card.card ?? {}), board_row: row } };
}

/**
 * Each question once. A card beats its board row: the card carries the answer buttons. An older
 * head lists both when the row's words differ from the card's shortened title.
 */
export function uniqueAttention(items: LetibotAttentionItem[]): LetibotAttentionItem[] {
  const out: LetibotAttentionItem[] = [];
  const at = new Map<string, number>();
  for (const item of items) {
    if (item.kind !== 'card' && item.kind !== 'board') {
      out.push(item);
      continue;
    }
    const key = questionKey(item);
    const seen = at.get(key);
    if (seen == null) {
      at.set(key, out.length);
      out.push(item);
    } else if (out[seen].kind !== 'card' && item.kind === 'card') {
      out[seen] = withRow(item, out[seen]);
    } else if (out[seen].kind === 'card' && item.kind === 'board') {
      out[seen] = withRow(out[seen], item);
    }
  }
  return out;
}

function waitingOf(items: LetibotAttentionItem[]): DigestWaiting[] {
  return uniqueAttention(items).map((item) => ({
    id: item.id,
    kind: item.kind,
    question: flat(item.body) || flat(item.title) || item.kind,
    source: sourceOf(item),
    context: contextOf(item),
    since_ms: item.since_ms,
    options: optionsOf(item),
  }));
}

/** Entries that say the same thing about the same thing, as one line with a count. */
function grouped(entries: DigestEntry[], quiet: string[] = []): DigestLine[] {
  const out: DigestLine[] = [];
  const at = new Map<string, number>();
  for (const e of entries) {
    const key = e.id || e.title;
    const body = quiet.includes(flat(e.body)) ? '' : oneLine(e.body);
    const seen = at.get(key);
    if (seen != null) {
      out[seen].count += 1;
      out[seen].detail = body || out[seen].detail;
      continue;
    }
    at.set(key, out.length);
    out.push({ text: oneLine(e.title), count: 1, detail: body });
  }
  return out;
}

/** The room an entry came from: its own field, else its tag `room:<room>:<seq>`. */
function roomOf(e: DigestEntry): string {
  if (e.room) {
    return e.room;
  }
  const match = /^room:(.+):\d+$/.exec(e.id ?? '');
  return match ? match[1] : '';
}

function authorOf(e: DigestEntry): string {
  return e.author || e.title.replace(/ (wrote to you|in .+)$/, '');
}

function messagesOf(entries: DigestEntry[]): DigestMessages {
  const peers: string[] = [];
  const rooms = new Map<string, number>();
  let dm = 0;
  for (const e of entries) {
    const room = roomOf(e);
    if (room === DM_ROOM) {
      dm += 1;
      const peer = authorOf(e);
      if (peer !== '' && !peers.includes(peer)) {
        peers.push(peer);
      }
    } else {
      rooms.set(room, (rooms.get(room) ?? 0) + 1);
    }
  }
  return { dm, peers, rooms: [...rooms].map(([room, count]) => ({ room, count })) };
}

/** The sections, from data alone: each question once, repeats counted, room lines as counts. */
export function digestSections(input: DigestInput): DigestSections {
  const { entries, decisions } = input;
  const waiting = waitingOf(input.waiting);
  const asked = new Set(
    input.waiting.flatMap((item) => {
      const reqId = str(item.card?.req_id);
      return [`attention:${item.id}`, ...(reqId !== '' ? [`card:${reqId}`] : [])];
    }),
  );
  const isRoom = (e: DigestEntry) =>
    (e.kind === 'mention' || e.kind === 'reminder') && roomOf(e) !== '';
  return {
    waiting,
    failed: grouped(
      entries.filter((e) => e.kind === 'failed'),
      ['The session stopped while working.'],
    ),
    done: grouped(
      entries.filter((e) => e.kind === 'done'),
      ['The turn ended.'],
    ),
    decisions: [...decisions]
      .sort((a, b) => a.seq - b.seq)
      .map((d) => ({ text: oneLine(`${d.author} in ${d.room}: ${d.text}`), count: 1, detail: '' })),
    also: grouped(
      entries.filter(
        (e) => e.kind !== 'done' && e.kind !== 'failed' && !isRoom(e) && !asked.has(e.id ?? ''),
      ),
    ),
    messages: messagesOf(entries.filter(isRoom)),
  };
}

const times = (count: number) => (count > 1 ? ` x${count}` : '');

function lineText(line: DigestLine): string {
  return `${line.text}${times(line.count)}${line.detail ? ` - ${line.detail}` : ''}`;
}

/** The room counts as lines: what the DM pane and the rooms hold, never their words. */
function messageLines(m: DigestMessages): string[] {
  const out: string[] = [];
  if (m.dm > 0) {
    const from = m.peers.length > 0 ? ` from ${m.peers.join(', ')}` : '';
    out.push(`${m.dm} direct message${m.dm === 1 ? '' : 's'}${from}, in the DM pane`);
  }
  for (const { room, count } of m.rooms) {
    out.push(`${count} mention${count === 1 ? '' : 's'} in ${room}`);
  }
  return out;
}

/** The digest as markdown and as sections: waiting, failed, finished, decisions, the rest. */
export function buildDigest(input: DigestInput): Digest {
  const { nowMs } = input;
  const sections = digestSections(input);
  const { waiting, failed, done, decisions, also, messages } = sections;
  const lines: string[] = [];
  const section = (heading: string, rows: string[]) => {
    if (rows.length === 0) {
      return;
    }
    lines.push(`**${heading}**`, ...rows.map((row) => `- ${row}`), '');
  };
  section(
    `Waiting on you (${waiting.length})`,
    waiting.map((w) => `${w.question}${w.source ? ` - ${w.source}` : ''}${age(nowMs, w.since_ms)}`),
  );
  section(`Failed (${failed.length})`, failed.map(lineText));
  section(`Finished (${done.length})`, done.map(lineText));
  section(`Decisions (${decisions.length})`, decisions.map(lineText));
  const other = [...also.map(lineText), ...messageLines(messages)];
  section(`Also (${other.length})`, other);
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
    ...sections,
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
