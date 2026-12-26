/**
 * Rows the harness put in a session (a monitor finding, a relayed room message) as the chat draws
 * them: `letibot-notice` fences, one quiet labelled line each, never prose of the model's answer.
 */

/** One room message a notice row carries, as head-api's `messages` spells it. */
export type LetibotNoteMessage = {
  room: string;
  from: string | null;
  seq: number;
  text: string;
};

/** What a notice item says about itself; both keys are absent on a head-api older than stack 11. */
export type LetibotNoteFacts = {
  of?: string;
  messages?: LetibotNoteMessage[];
};

/** The `code` a note without a kind of its own carries. */
export const LETIBOT_NOTE_CODE = 'transcript_note';
/** The `code` of a line the daemon wrote about itself (`[restart] ...`); its tag is the label. */
export const LETIBOT_DAEMON_CODE = 'daemon';
/** The `code` of a prompt row the live stream carries from another head. */
export const LETIBOT_PROMPT_CODE = 'prompt';
const NOTE_KINDS = new Set(['monitor', 'room', 'meanwhile']);

/** The `[tag] ` prefixes harnessd opens its own session lines with, besides monitor and meanwhile. */
export const DAEMON_TAGS: ReadonlySet<string> = new Set([
  'restart',
  'shadow',
  'gate',
  'usage',
  'reseat',
  'parent',
  'nudge',
  'fallback',
  'provider',
  'outage',
  'interrupted',
  'limit',
  'workspace',
]);

const DAEMON_HEAD = /^\[([a-z]+)\] \S/;

/** The daemon tag a line opens with, or null for anything else. */
export function daemonTag(line: string): string | null {
  const head = DAEMON_HEAD.exec(line);
  return head != null && DAEMON_TAGS.has(head[1]) ? head[1] : null;
}

type NoteContract = {
  version: 1;
  level: 'info';
  code: string;
  text: string;
  model: '';
  since_ms: 0;
  label?: string;
};

function fence(code: string, text: string, label?: string): string {
  const contract: NoteContract = { version: 1, level: 'info', code, text, model: '', since_ms: 0 };
  if (label) {
    contract.label = label;
  }
  return '```letibot-notice\n' + JSON.stringify(contract) + '\n```';
}

/** A prompt another head sent the session, drawn as a line of the chat, never as the reply. */
export function promptFence(text: string): string {
  return fence(LETIBOT_PROMPT_CODE, text.trim());
}

/** `#host · alex@box1`: the room, then who said it when the room names a sender. */
export function roomLabel(room: string, from: string | null | undefined): string {
  return from ? `#${room} · ${from}` : `#${room}`;
}

/** head-api's `messages`, kept only where every key has the type the contract gives it. */
export function roomMessages(value: unknown): LetibotNoteMessage[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const out: LetibotNoteMessage[] = [];
  for (const raw of value) {
    if (typeof raw !== 'object' || raw === null) {
      continue;
    }
    const m = raw as Record<string, unknown>;
    if (typeof m.room !== 'string' || m.room === '' || typeof m.text !== 'string') {
      continue;
    }
    out.push({
      room: m.room,
      from: typeof m.from === 'string' && m.from !== '' ? m.from : null,
      seq: typeof m.seq === 'number' && Number.isFinite(m.seq) ? m.seq : 0,
      text: m.text,
    });
  }
  return out;
}

/** The text after a leading `[tag] `, when the text opens with that tag. */
function untagged(text: string, tag: string): string {
  const head = `[${tag}]`;
  return text.startsWith(head) ? text.slice(head.length).trim() : text;
}

/**
 * The fences one notice row becomes. With head-api's `of` each room message is its own line
 * labelled by room and sender, and a tagged note loses the tag its chip or label already says.
 * Without `of` (an older head) the row is one generic note with its text as written.
 */
export function noteFences(text: string, facts: LetibotNoteFacts = {}): string[] {
  const body = text.trim();
  const of = facts.of;
  const messages = facts.messages ?? [];
  if (body === '' && messages.length === 0) {
    return [];
  }
  if (of == null || of === '') {
    return [fence(LETIBOT_NOTE_CODE, body)];
  }
  if (messages.length > 0) {
    return messages
      .filter((m) => m.text.trim() !== '')
      .map((m) => fence('room', m.text.trim(), roomLabel(m.room, m.from)));
  }
  if (NOTE_KINDS.has(of)) {
    return [fence(of, untagged(body, of))];
  }
  if (DAEMON_TAGS.has(of)) {
    return [fence(LETIBOT_DAEMON_CODE, untagged(body, of), of)];
  }
  if (of === 'other') {
    return [fence(LETIBOT_NOTE_CODE, body)];
  }
  return [fence(LETIBOT_NOTE_CODE, untagged(body, of), of)];
}

/* The daemon's own shapes, for replies stored as prose before the notes were fences. */
const ROOM_HEAD = /^#(\d+) \[([^\]\s]+)\] from (\S+) \([^)\n]*\) to [^\n]*$/;
const MONITOR_HEAD = /^\[monitor\] \S/;
const MEANWHILE_HEAD = /^\[meanwhile\] \d+ room messages? while /;

/** One room delivery as the daemon writes it: the header, then every body line quoted. */
function roomParagraph(paragraph: string): string | null {
  const lines = paragraph.split('\n');
  const head = ROOM_HEAD.exec(lines[0]);
  if (!head || lines.length < 2 || !lines.slice(1).every((l) => l.startsWith('>'))) {
    return null;
  }
  const body = lines
    .slice(1)
    .map((l) => (l.startsWith('> ') ? l.slice(2) : l.slice(1)))
    .join('\n')
    .trim();
  return body === '' ? null : fence('room', body, roomLabel(head[2], head[3]));
}

/**
 * A stored reply's text with the daemon's injected paragraphs (a room delivery, a monitor note)
 * as note fences. Null when it has none, so a reply the model wrote is never touched.
 */
export function proseNotes(text: string): string | null {
  if (
    !text.includes('[monitor] ') &&
    !text.includes('[meanwhile] ') &&
    !/^#\d+ \[/m.test(text) &&
    !/^\[[a-z]+\] /m.test(text)
  ) {
    return null;
  }
  let rooms = 0;
  let changed = false;
  const mapped = text.split('\n\n').map((paragraph) => {
    const trimmed = paragraph.trim();
    const room = roomParagraph(trimmed);
    if (room != null) {
      rooms += 1;
      changed = true;
      return room;
    }
    if (MONITOR_HEAD.test(trimmed)) {
      changed = true;
      return fence('monitor', untagged(trimmed, 'monitor'));
    }
    const tag = daemonTag(trimmed);
    if (tag != null) {
      changed = true;
      return fence(LETIBOT_DAEMON_CODE, untagged(trimmed, tag), tag);
    }
    return paragraph;
  });
  // A held digest's count line goes once its room lines are notes: they say the same, one each.
  const out = rooms > 0 ? mapped.filter((p) => !MEANWHILE_HEAD.test(p.trim())) : mapped;
  return changed ? out.join('\n\n') : null;
}
