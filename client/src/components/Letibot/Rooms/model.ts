import type { LetibotRoom, LetibotRoomMessage, LetibotSeat } from '~/data-provider/Letibot/rooms';
import type { TranslationKeys } from '~/hooks';

/** A room with no line for this long is quiet: folded away under the active ones, never hidden. */
export const QUIET_AFTER_S = 7 * 24 * 60 * 60;
/** Past this a badge stops counting: a hundred unread lines read the same as five hundred. */
export const BADGE_CAP = 99;
/** The author head-api writes for a line the chat said. */
export const OPERATOR = 'operator';

/** The author's seat, as the row's `kind`, for the name's tooltip. A new word reads as neutral. */
export const KIND_LABEL: Record<string, TranslationKeys> = {
  operator: 'com_ui_letibot_rooms_kind_operator',
  session: 'com_ui_letibot_rooms_kind_session',
  external: 'com_ui_letibot_rooms_kind_external',
  harness: 'com_ui_letibot_rooms_kind_harness',
};

/** Whether a line is the reader's own: said by the chat (`operator`) or by the reader's seat. */
export const isOwnLine = (author: string, you: string): boolean =>
  author === OPERATOR || (you !== '' && author === you);

/** The badge text for a count: nothing at 0, the number up to the cap, `99+` above it. */
export function unreadBadge(count: number): string {
  if (!Number.isFinite(count) || count <= 0) {
    return '';
  }
  return count > BADGE_CAP ? `${BADGE_CAP}+` : String(Math.floor(count));
}

/** The short hash of a project room, for the detail line under its name. */
export function roomKey(room: LetibotRoom): string {
  if (room.project) {
    return room.project;
  }
  const slash = room.room.indexOf('/');
  return slash >= 0 ? room.room.slice(slash + 1) : '';
}

/** What a person calls the room: the project's folder, `host` for the box's own, else the id. */
export function roomName(room: LetibotRoom): string {
  const label = room.label?.trim();
  if (label) {
    return label;
  }
  return room.room;
}

/** Whether the head sent the names and times this panel sorts by. An older head sends neither. */
export function headKnowsActivity(rooms: LetibotRoom[]): boolean {
  return rooms.some((room) => room.last_ts !== undefined);
}

/**
 * Unread lines since this person last read the room. A newer head counts them from the chat's own
 * mark; an older one only has the operator principal's count, which is shown capped.
 */
export function roomUnread(room: LetibotRoom, newHead: boolean): number {
  if (newHead) {
    return room.unread_since_read ?? 0;
  }
  return room.unread;
}

/** Quiet: archived, empty, or no line for a week. Unread mail is never quiet. */
export function isQuiet(room: LetibotRoom, newHead: boolean, nowS: number): boolean {
  if (roomUnread(room, newHead) > 0) {
    return false;
  }
  if (room.archived_ms != null || room.last_seq === 0) {
    return true;
  }
  if (room.last_ts == null || room.last_ts <= 0) {
    return false;
  }
  const ts = room.last_ts > 1e11 ? room.last_ts / 1000 : room.last_ts;
  return nowS - ts > QUIET_AFTER_S;
}

/** Newest activity first: the newest line's time, then its seq, then the name. */
export function byActivity(a: LetibotRoom, b: LetibotRoom): number {
  const time = (b.last_ts ?? 0) - (a.last_ts ?? 0);
  if (time !== 0) {
    return time;
  }
  if (b.last_seq !== a.last_seq) {
    return b.last_seq - a.last_seq;
  }
  return roomName(a).localeCompare(roomName(b));
}

/** The rooms split into the ones in use, newest first, and the quiet ones folded under them. */
export function arrangeRooms(
  rooms: LetibotRoom[],
  nowS: number,
): { active: LetibotRoom[]; quiet: LetibotRoom[]; newHead: boolean } {
  const newHead = headKnowsActivity(rooms);
  const listed = rooms.filter((room) => room.room !== 'dm');
  const sorted = [...listed].sort(byActivity);
  return {
    active: sorted.filter((room) => !isQuiet(room, newHead, nowS)),
    quiet: sorted.filter((room) => isQuiet(room, newHead, nowS)),
    newHead,
  };
}

/** `name@box` without the box, for matching a line's author against a seat's handle. */
function local(handle: string): string {
  const at = handle.lastIndexOf('@');
  return at > 0 ? handle.slice(0, at) : handle;
}

/** Whether two spellings name one seat: the same handle, or one of them written without its box. */
export function samePeer(a: string, b: string): boolean {
  if (a === b) {
    return true;
  }
  const aBoxed = a.includes('@');
  const bBoxed = b.includes('@');
  if (aBoxed === bBoxed) {
    return false;
  }
  return local(a) === local(b);
}

/** The other end of a dm line: its addressee when the chat said it, else its author. */
export function dmPeer(message: LetibotRoomMessage, you: string): string {
  const mine = message.author === OPERATOR || (you !== '' && message.author === you);
  return (mine ? message.to : message.author) ?? '';
}

export type DmThread = {
  peer: string;
  last: LetibotRoomMessage;
  unread: number;
};

/** The dm lines grouped by the seat on the other end, the newest conversation first. */
export function dmThreads(
  messages: LetibotRoomMessage[],
  you: string,
  marks: Record<string, number>,
): DmThread[] {
  const threads: DmThread[] = [];
  for (const message of messages) {
    const peer = dmPeer(message, you);
    if (peer === '') {
      continue;
    }
    let thread = threads.find((t) => samePeer(t.peer, peer));
    if (thread == null) {
      thread = { peer, last: message, unread: 0 };
      threads.push(thread);
    }
    /* Keep the boxed spelling: it is the one a reply is addressed to. */
    if (!thread.peer.includes('@') && peer.includes('@')) {
      thread.peer = peer;
    }
    if (message.seq >= thread.last.seq) {
      thread.last = message;
    }
  }
  /* `dm:` is where the dm list stood on the first visit: older lines are not new mail. */
  const floor = marks[DM_FLOOR] ?? 0;
  for (const thread of threads) {
    const own = marks[dmMarkKey(thread.peer)] ?? marks[dmMarkKey(local(thread.peer))] ?? 0;
    const mark = Math.max(own, floor);
    thread.unread = messages.filter(
      (m) => m.seq > mark && m.author !== OPERATOR && samePeer(dmPeer(m, you), thread.peer),
    ).length;
  }
  return threads.sort((a, b) => b.last.seq - a.last.seq);
}

/** Two reads of one room as one, oldest first; a line in both is taken from `newer`. */
export function mergeLines(
  older: LetibotRoomMessage[],
  newer: LetibotRoomMessage[],
): LetibotRoomMessage[] {
  if (older.length === 0) {
    return newer;
  }
  const bySeq = new Map<number, LetibotRoomMessage>();
  for (const line of older) {
    bySeq.set(line.seq, line);
  }
  for (const line of newer) {
    bySeq.set(line.seq, line);
  }
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

/**
 * What one page read with `before: cursor` adds. A head that ignores `before` answers the newest
 * lines again: nothing under the cursor, so that page ends the history instead of repeating it.
 */
export function olderPage(
  page: LetibotRoomMessage[],
  cursor: number,
  size: number,
): { lines: LetibotRoomMessage[]; end: boolean } {
  const lines = page.filter((line) => line.seq < cursor);
  return { lines, end: lines.length === 0 || page.length < size };
}

/** The lines of one dm conversation, oldest first. */
export function dmLines(
  messages: LetibotRoomMessage[],
  peer: string,
  you: string,
): LetibotRoomMessage[] {
  return messages.filter((message) => samePeer(dmPeer(message, you), peer));
}

export const dmMarkKey = (peer: string) => `dm:${peer}`;
export const DM_FLOOR = 'dm:';

/** The first visit's floor for dm unread counts: the newest dm line then, set once. */
export function baselineDmFloor(endpoint: string, lastSeq: number): void {
  const marks = loadMarks(endpoint);
  if (marks[DM_FLOOR] == null) {
    marks[DM_FLOOR] = lastSeq;
    saveMarks(endpoint, marks);
  }
}

/** The part of a seat id after `box/`: `cc-…`, `s-…`, `s-room-…`. */
function localId(id: string): string {
  return id.includes('/') ? id.slice(id.indexOf('/') + 1) : id;
}

/** A seat's kind of thing, for ordering: Claude Code seats, then sessions, then the rest. */
function seatRank(seat: LetibotSeat): number {
  const local = localId(seat.id);
  if (local.startsWith('cc-') || seat.id.startsWith('cc@') || seat.kind === 'external') {
    return 0;
  }
  if (seat.kind === 'session') {
    return 1;
  }
  return 2;
}

/**
 * The box a seat is on: the head's `box`, else the host in its seat id, else the `@box` of its
 * handle. Empty only when none of them names one.
 */
export function seatBox(seat: LetibotSeat): string {
  if (seat.box) {
    return seat.box;
  }
  for (const id of [seat.seat_id, seat.id]) {
    const slash = id?.indexOf('/') ?? -1;
    if (slash > 0) {
      return id.slice(0, slash);
    }
  }
  const at = seat.name.lastIndexOf('@');
  return at > 0 ? seat.name.slice(at + 1) : '';
}

/** A box's room coordinator holds the seat `s-room-<host key>`; harnessd mints no other `s-room-`. */
const COORDINATOR_PREFIX = 's-room-';
/** A project's review queue seat: `s-gatekeeper-<project key>`. */
const GATEKEEPER_PREFIX = 's-gatekeeper-';
/** The title the harness gives a session it started for a project's room digest. */
const DIGEST_TITLE = /^(\d+)-project-[0-9a-f]+-digest$/;

/** Why a seat is plumbing rather than somebody to talk to, or null for an agent a person uses. */
export type InfraKind = 'coordinator' | 'gatekeeper' | 'digest' | 'harness';

const INFRA_ORDER: InfraKind[] = ['coordinator', 'gatekeeper', 'digest', 'harness'];

export function infraKind(seat: LetibotSeat): InfraKind | null {
  if (seat.kind === 'harness') {
    return 'harness';
  }
  if (
    [seat.seat_id, seat.id].some((id) => id != null && localId(id).startsWith(COORDINATOR_PREFIX))
  ) {
    return 'coordinator';
  }
  if (
    [seat.seat_id, seat.id].some((id) => id != null && localId(id).startsWith(GATEKEEPER_PREFIX))
  ) {
    return 'gatekeeper';
  }
  if (seat.kind === 'session' && DIGEST_TITLE.test(seat.label.trim())) {
    return 'digest';
  }
  return null;
}

/** The project key a review queue seat serves, cut to the eight characters a person compares. */
export function gatekeeperProject(seat: LetibotSeat): string {
  for (const id of [seat.seat_id, seat.id]) {
    const local = id == null ? '' : localId(id);
    if (local.startsWith(GATEKEEPER_PREFIX)) {
      return local.slice(GATEKEEPER_PREFIX.length, GATEKEEPER_PREFIX.length + 8);
    }
  }
  return '';
}

/** The number a digest session's title starts with, for a readable label. */
export function digestNumber(seat: LetibotSeat): string {
  return DIGEST_TITLE.exec(seat.label.trim())?.[1] ?? '';
}

/** A seat with the packages it started folded under it: one row, and the tail it expands to. */
export type SeatEntry = { seat: LetibotSeat; children: LetibotSeat[] };

export type SeatGroup = { box: string; entries: SeatEntry[]; home: boolean };
export type SeatSections = {
  people: LetibotSeat[];
  agents: SeatGroup[];
  infra: LetibotSeat[];
  /** What the fold took out of the list: packages under a parent, and day-silent seats. */
  folded: number;
  /** Whether the head sent the verdicts a fold reads; an older one's list is shown as it came. */
  foldable: boolean;
};

/** The key one row is joined by: its id when it carries one, else its handle. */
const seatKey = (seat: LetibotSeat): string => (seat.id.trim() !== '' ? seat.id.trim() : seat.name);

/** Whether these rows carry the coordinator's verdicts. An older head sent none and folded nothing. */
export function seatsCarryFoldKeys(seats: LetibotSeat[]): boolean {
  return seats.some(
    (seat) =>
      typeof seat.infra === 'boolean' ||
      typeof seat.gone === 'boolean' ||
      typeof seat.children_count === 'number' ||
      (seat.parent != null && seat.parent.trim() !== ''),
  );
}

/** Where a plumbing seat sorts: an id the head calls its own but spells no known kind goes last. */
function infraRank(seat: LetibotSeat): number {
  const kind = infraKind(seat);
  return kind == null ? INFRA_ORDER.length : INFRA_ORDER.indexOf(kind);
}

const bySeat = (a: LetibotSeat, b: LetibotSeat) =>
  seatRank(a) - seatRank(b) || a.name.localeCompare(b.name);

/**
 * The agents a person can message, by box: the head's own box first and open, others after it.
 * People and plumbing are not here; see `seatSections`.
 */
export function seatGroups(seats: LetibotSeat[], you: string): SeatGroup[] {
  return seatSections(seats, you).agents;
}

/**
 * The seat list split by what is behind each seat, from the head's `kind`: people (an `operator`
 * seat other than this one), agents by box with each seat's packages folded under it, and
 * infrastructure (room coordinators, digest sessions, the harness) that a phone list folds away.
 *
 * The head's own verdicts drive the two folds: a seat the coordinator marks `gone` — nothing heard
 * of it for a day — is left out until the person asks for everything, and a seat with a `parent`
 * listed here is drawn under that parent with a count instead of on a line of its own. A package
 * whose parent is not in the list stays on its own line: a fold must never swallow a seat. An older
 * head sends no verdicts at all, and its list is the list it sent.
 */
export function seatSections(seats: LetibotSeat[], you: string, showAll = false): SeatSections {
  const isSelf = (seat: LetibotSeat) => seat.id === you || seat.name === you;
  const others = seats.filter((seat) => !isSelf(seat));
  const people = others.filter((seat) => seat.kind === OPERATOR).sort(bySeat);
  /*
   * Asking for everything is the roster, not a different fold of it: on `showAll` the machinery is
   * a seat like any other and its own fold is gone, so one control opens one thing.
   */
  const infra = showAll
    ? []
    : others
        .filter(
          (seat) => seat.kind !== OPERATOR && (seat.infra === true || infraKind(seat) != null),
        )
        .sort(
          (a, b) =>
            infraRank(a) - infraRank(b) ||
            seatBox(a).localeCompare(seatBox(b)) ||
            a.name.localeCompare(b.name),
        );
  const plumbing = new Set(infra.map(seatKey));
  const rest = others.filter((seat) => seat.kind !== OPERATOR && !plumbing.has(seatKey(seat)));
  const listed = rest.filter((seat) => showAll || seat.gone !== true);
  const silent = rest.length - listed.length;
  const byKey = new Map(listed.map((seat) => [seatKey(seat), seat]));
  /** The listed seat a row folds under, or null when it is one itself. A cycle folds nobody. */
  const rootOf = (seat: LetibotSeat): LetibotSeat | null => {
    let current = seat;
    const trail = new Set<string>([seatKey(seat)]);
    for (;;) {
      const key = current.parent?.trim() ?? '';
      if (key === '' || !byKey.has(key)) {
        return current === seat ? null : current;
      }
      if (trail.has(key)) {
        return null;
      }
      trail.add(key);
      current = byKey.get(key) as LetibotSeat;
    }
  };
  const children = new Map<string, LetibotSeat[]>();
  const roots: LetibotSeat[] = [];
  let folded = 0;
  for (const seat of listed) {
    const root = rootOf(seat);
    if (root == null) {
      roots.push(seat);
      continue;
    }
    const under = children.get(seatKey(root)) ?? [];
    under.push(seat);
    children.set(seatKey(root), under);
    folded += 1;
  }
  const self = seats.find(isSelf);
  const counts = new Map<string, number>();
  for (const seat of roots) {
    counts.set(seatBox(seat), (counts.get(seatBox(seat)) ?? 0) + 1);
  }
  let home = self != null ? seatBox(self) : '';
  if (home === '') {
    let most = -1;
    for (const [box, n] of counts) {
      if (box !== '' && n > most) {
        home = box;
        most = n;
      }
    }
  }
  const groups = new Map<string, LetibotSeat[]>();
  for (const seat of roots) {
    const box = seatBox(seat);
    const list = groups.get(box) ?? [];
    list.push(seat);
    groups.set(box, list);
  }
  const grouped = [...groups.entries()]
    .map(([box, list]) => ({
      box,
      home: box !== '' && box === home,
      entries: list
        .sort(bySeat)
        .map((seat) => ({ seat, children: (children.get(seatKey(seat)) ?? []).sort(bySeat) })),
    }))
    // Home first, named boxes by name, a seat with no box last.
    .sort(
      (a, b) =>
        Number(b.home) - Number(a.home) ||
        Number(a.box === '') - Number(b.box === '') ||
        a.box.localeCompare(b.box),
    );
  return {
    people,
    agents: grouped,
    infra,
    folded: folded + silent,
    foldable: seatsCarryFoldKeys(seats),
  };
}

/** The line under a seat's handle: what it is doing, else its session title. */
export function seatDetail(seat: LetibotSeat): string {
  return seat.doing.trim() || seat.label.trim();
}

/** Read marks: the newest `seq` this person has seen, by room id or `dm:<peer>`. */
export type ReadMarks = Record<string, number>;

/**
 * "Show all seats", kept per browser and per endpoint: the fold is a preference, not a fact, and a
 * person who works with the plumbing every day should not have to unfold it on every visit.
 */
const showAllKey = (endpoint: string) => `letibot-rooms-show-all:${endpoint}`;

export function loadShowAll(endpoint: string): boolean {
  try {
    return localStorage.getItem(showAllKey(endpoint)) === '1';
  } catch {
    return false;
  }
}

export function saveShowAll(endpoint: string, on: boolean): void {
  try {
    localStorage.setItem(showAllKey(endpoint), on ? '1' : '0');
  } catch {
    /* A browser that keeps nothing simply folds again next time. */
  }
}

const marksKey = (endpoint: string) => `letibot-rooms-read:${endpoint}`;

export function loadMarks(endpoint: string): ReadMarks {
  try {
    const raw = localStorage.getItem(marksKey(endpoint));
    const parsed: unknown = raw == null ? {} : JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    const marks: ReadMarks = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'number' && Number.isInteger(value) && value >= 0) {
        marks[key] = value;
      }
    }
    return marks;
  } catch {
    return {};
  }
}

export function saveMarks(endpoint: string, marks: ReadMarks): void {
  try {
    localStorage.setItem(marksKey(endpoint), JSON.stringify(marks));
  } catch {
    /* A browser that keeps nothing counts from the head's own number next time. */
  }
}

/** Move one mark forward; a mark never moves back, so a late read cannot resurrect old mail. */
export function markRead(endpoint: string, key: string, seq: number): ReadMarks {
  const marks = loadMarks(endpoint);
  if ((marks[key] ?? -1) < seq) {
    marks[key] = seq;
    saveMarks(endpoint, marks);
  }
  return marks;
}

/** The room marks as head-api's `read` query: `<room>:<seq>` pairs, the room percent-encoded. */
export function marksQuery(marks: ReadMarks): string {
  return Object.entries(marks)
    .filter(([key]) => !key.startsWith('dm:'))
    .map(([room, seq]) => `${encodeURIComponent(room)}:${seq}`)
    .join(',');
}

/**
 * A room this browser sees for the first time starts where the operator's own seat left it: its
 * newest line less the head's unread count for the operator. A new browser shows the operator's
 * unread mail, not a box's whole history and not nothing.
 */
export function baselineMarks(endpoint: string, rooms: LetibotRoom[]): void {
  const marks = loadMarks(endpoint);
  let changed = false;
  for (const room of rooms) {
    if (marks[room.room] == null) {
      const unread = Math.min(Math.max(Math.floor(room.unread ?? 0), 0), room.last_seq);
      marks[room.room] = room.last_seq - unread;
      changed = true;
    }
  }
  if (changed) {
    saveMarks(endpoint, marks);
  }
}

/**
 * The line a room opens on: the first one from someone else after the reader's mark. None when
 * there is no mark or nothing past it, and then the room opens at its newest line.
 */
export function firstUnreadSeq(rows: LetibotRoomMessage[], mark: number | null): number | null {
  if (mark == null) {
    return null;
  }
  return rows.find((row) => row.seq > mark && row.author !== OPERATOR)?.seq ?? null;
}

/** How close to the end a scroller still counts as at the newest line, in pixels. */
export const AT_END_PX = 40;

export function atEnd(el: { scrollHeight: number; scrollTop: number; clientHeight: number }) {
  return el.scrollHeight - el.scrollTop - el.clientHeight < AT_END_PX;
}
